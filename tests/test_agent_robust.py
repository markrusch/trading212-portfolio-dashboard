"""The agent against a pretend Anthropic API that fails in every way a real one can, through the real SDK."""
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import anthropic
import pytest

from portfolio_dashboard import agent as AG, config, research_tools as RT, server


def sse(*blocks, stop="end_turn", model="claude-opus-5-6", cut_after=None, error=None):
    """The event stream of one answer. Blocks: text, or (tool name, input)."""
    ev = [{"type": "message_start", "message": {"id": "m", "type": "message", "role": "assistant", "model": model, "content": [], "stop_reason": None,
                                                 "stop_sequence": None, "usage": {"input_tokens": 1000, "output_tokens": 1}}}]
    for i, b in enumerate(blocks):
        if isinstance(b, str):
            ev += [{"type": "content_block_start", "index": i, "content_block": {"type": "text", "text": ""}},
                   {"type": "content_block_delta", "index": i, "delta": {"type": "text_delta", "text": b}}]
        else:
            ev += [{"type": "content_block_start", "index": i, "content_block": {"type": "tool_use", "id": f"toolu_{b[0]}_{i}", "name": b[0], "input": {}}},
                   {"type": "content_block_delta", "index": i, "delta": {"type": "input_json_delta", "partial_json": json.dumps(b[1])}}]
            stop = "tool_use" if stop == "end_turn" else stop
        ev.append({"type": "content_block_stop", "index": i})
    ev += [{"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 20}}, {"type": "message_stop"}]
    if cut_after is not None:
        ev = ev[:cut_after]
    if error:
        ev.append({"type": "error", "error": {"type": error, "message": error}})
    return "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in ev)


def refuse(code, kind, message):
    return code, {"type": "error", "error": {"type": kind, "message": message}}


@pytest.fixture()
def api(monkeypatch, tmp_path):
    """api.script holds what is answered in turn; api.seen what was asked."""
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "_demo", True)
    monkeypatch.setattr(AG, "CONFIG_FILE", tmp_path / "none.toml")
    monkeypatch.setattr(AG, "WAITS", (0, 0, 0))
    monkeypatch.setattr(AG, "_without", {})
    monkeypatch.setattr(AG, "_threads", {})

    class Api(BaseHTTPRequestHandler):
        script, seen = [], []

        def log_message(self, *a):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            Api.seen.append({**body, "_betas": self.headers.get("anthropic-beta") or ""})
            x = Api.script.pop(0) if Api.script else sse("Nothing left")
            x = x() if callable(x) else x
            if isinstance(x, tuple):
                raw = json.dumps(x[1]).encode()
                self.send_response(x[0])
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("x-should-retry", "false")
                self.end_headers()
                self.wfile.write(raw)
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(x.encode()) + (50 if "message_stop" not in x and '"error"' not in x else 0)))   # a cut stream ends too early
            self.end_headers()
            self.wfile.write(x.encode())
            self.close_connection = True

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Api)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    c = anthropic.Anthropic(api_key="test", base_url=f"http://127.0.0.1:{srv.server_address[1]}", max_retries=0, timeout=10)
    monkeypatch.setattr(AG, "client", lambda: c)
    yield Api
    srv.shutdown()
    srv.server_close()


def finish(t, limit=15):
    end = time.time() + limit
    while t.running and time.time() < end:
        time.sleep(0.02)
    assert not t.running
    return t


def ask(text="hello", tid=None, **kw):
    return finish(AG.start_turn(tid, text, None, **kw))


def text_of(t):
    return "".join(p["text"] for p in t.display[-1]["parts"] if p["kind"] == "text")


def test_the_request_fits_the_model_and_old_conversations(api):
    api.script = [sse("Hi")]
    t = ask()
    r = api.seen[0]
    assert r["model"] == "claude-opus-5-6" and r["output_config"] == {"effort": "medium"}
    assert r["thinking"]["block_binding"] == {"prefix_mismatch_behavior": "drop_block"} and "thinking-binding-controls" in r["_betas"]
    assert t.last["status"] == "done" and t.display[-1]["model"] == "claude-opus-5-6"


@pytest.mark.parametrize("trouble", [
    refuse(529, "overloaded_error", "Overloaded"), refuse(500, "api_error", "Oops"), refuse(429, "rate_limit_error", "Slow down"),
    sse("Half an ans", cut_after=3, error="overloaded_error"), sse("Half an ans", cut_after=3)])
def test_a_failing_step_is_done_again_without_doubling_the_text(api, trouble):
    api.script = [trouble, trouble, sse("The whole answer")]
    t = ask()
    assert text_of(t) == "The whole answer" and t.last["status"] == "done"
    assert [e["type"] for e in t.events].count("again") == 2 and len(api.seen) == 3
    assert api.seen[0]["messages"] == api.seen[2]["messages"]


def test_when_it_stays_down_the_work_is_kept_and_can_be_continued(api, monkeypatch):
    monkeypatch.setattr(RT, "run_tool", lambda n, a: ('{"found": 1}', False, []))
    down = refuse(529, "overloaded_error", "Overloaded")
    api.script = [sse(("get_portfolio_overview", {})), down, down, down, down]
    t = ask()
    assert t.last["status"] == "error" and "press Continue" in t.display[-1]["parts"][-1]["text"]
    api.script = [sse("Finished after all")]
    finish(AG.start_turn(t.id, "", None, resume=True))
    assert text_of(t) == "Finished after all" and "found" in str(api.seen[-1]["messages"])
    assert [d["role"] for d in t.display] == ["user", "assistant", "assistant"]


def test_a_refused_key_or_empty_credit_is_explained_and_not_repeated(api):
    for x, words in ((refuse(401, "authentication_error", "invalid x-api-key"), "ANTHROPIC_API_KEY"),
                     (refuse(400, "invalid_request_error", "Your credit balance is too low"), "credit is used up")):
        api.seen.clear()
        api.script = [x]
        t = ask()
        assert words in t.display[-1]["parts"][-1]["text"] and len(api.seen) == 1 and t.last["status"] == "error"


def test_an_option_or_model_that_is_refused_is_left_out(api):
    api.script = [refuse(400, "invalid_request_error", "thinking.adaptive.block_binding: Extra inputs are not permitted"),
                  refuse(400, "invalid_request_error", "fallbacks: not supported for this model"), sse("Fine")]
    t = ask()
    assert text_of(t) == "Fine" and "block_binding" not in api.seen[-1]["thinking"] and "fallbacks" not in api.seen[-1]
    api.script = [refuse(404, "not_found_error", "model: claude-opus-5-6"), sse("From the older one")]
    t = ask()
    assert api.seen[-1]["model"] == AG.OLDER_MODEL and t.last["status"] == "done"
    assert any("not available" in p.get("text", "") for p in t.display[-1]["parts"])


def test_a_cut_off_or_missing_answer_is_finished(api):
    api.script = [sse("First half, ", stop="max_tokens"), sse("second half.")]
    t = ask()
    assert "First half, " in text_of(t) and "second half." in text_of(t) and t.last["status"] == "done"
    api.script = [sse(), sse("Here it is")]
    t = ask()
    assert text_of(t) == "Here it is" and t.last["status"] == "done"
    api.script = [sse(), sse()]
    assert ask().last["status"] == "limit"


def test_the_budget_ends_in_an_answer(api, monkeypatch):
    ran = []
    monkeypatch.setattr(RT, "run_tool", lambda n, a: (ran.append(n), ("{}", False, []))[1])
    monkeypatch.setitem(AG.DEFAULTS, "max_steps", 3)
    call = sse(("get_portfolio_overview", {}))
    api.script = [call, call, call, sse("My best answer")]
    t = ask()
    assert len(ran) == 2 and text_of(t) == "My best answer" and t.last["status"] == "done"
    monkeypatch.setitem(AG.DEFAULTS, "max_steps", 30)
    monkeypatch.setitem(AG.DEFAULTS, "max_cost_per_turn_usd", 0.01)      # a step costs 0.0044: two with data, the third is refused
    ran.clear()
    api.script = [call, call, call, sse("Within budget")]
    t = ask()
    assert len(ran) == 2 and t.last["status"] in ("done", "limit") and t.usage["cost_usd"] < 0.02
    monkeypatch.setitem(AG.DEFAULTS, "max_steps", 3)
    monkeypatch.setitem(AG.DEFAULTS, "max_cost_per_turn_usd", 3.0)
    api.script = [call] * 9
    t = ask()
    assert t.last["status"] == "limit" and t.display[-1]["steps"] == 5


def test_hanging_and_failing_tools_do_not_end_the_run(api, monkeypatch):
    def tool(name, args):
        if name == "get_portfolio_overview":
            time.sleep(3)
        raise RuntimeError("price service")
    monkeypatch.setattr(RT, "run_tool", tool)
    monkeypatch.setattr(AG, "_patience", lambda n: 0.5)
    api.script = [sse(("get_portfolio_overview", {}), ("get_research_journal", {})), sse("Without them")]
    t = ask()
    sent = str(api.seen[-1]["messages"][-1])
    assert "took too long" in sent and "RuntimeError" in sent and text_of(t) == "Without them" and t.last["status"] == "done"


def test_a_gap_in_prices_reaches_the_browser_as_valid_json(api, monkeypatch):
    nan = float("nan")
    chart = {"id": "c1", "title": "Prices", "type": "line", "x": ["a", "b"], "series": [{"name": "X", "y": [nan, 1.0]}]}
    monkeypatch.setattr(RT, "run_tool", lambda n, a: ("{}", False, [chart]))
    api.script = [sse(("plot_price_history", {"symbols": ["X"]})), sse("Done")]
    t = ask()
    strict = lambda s: json.loads(s, parse_constant=lambda c: pytest.fail(f"{c} is not JSON"))
    strict(t.path.read_text(encoding="utf-8"))
    for path in ("thread", "events"):
        out = config.plain_json(server.ROUTES[("GET", f"/api/agent/{path}")].run({"id": t.id, "thread": t.id, "since": "0"}))
        assert '"y": [null, 1.0]' in out and strict(out)


def test_a_restart_in_the_middle_is_shown_and_can_be_continued(api, monkeypatch):
    monkeypatch.setattr(RT, "run_tool", lambda n, a: ("{}", False, []))
    api.script = [sse(("get_portfolio_overview", {})), sse("x")]
    t = ask("what now")
    d = json.loads(t.path.read_text(encoding="utf-8"))     # the file as it was when the computer went off during the second step
    d["last"], d["messages"] = {"status": "running"}, d["messages"][:2]
    d["display"][-1] = {"role": "assistant", "parts": [{"kind": "tool", "id": "q", "name": "get_portfolio_overview", "input": {}}]}
    t.path.write_text(json.dumps(d), encoding="utf-8")
    AG._threads.clear()
    assert AG.list_threads()[0]["last"]["status"] == "interrupted"
    shown = server.ROUTES[("GET", "/api/agent/thread")].run({"id": t.id})
    assert shown["display"][-1]["summary"]["status"] == "interrupted" and not shown["running"]
    api.script = [sse("Picked up")]
    t2 = finish(AG.start_turn(t.id, "", None, resume=True))
    sent = api.seen[-1]["messages"]
    assert sent[2]["content"][0]["type"] == "tool_result" and "Continue from where you stopped" in str(sent[-1])
    assert text_of(t2) == "Picked up"


def test_repair_only_touches_an_unanswered_end():
    u = {"role": "user", "content": [{"type": "text", "text": "q"}]}
    search = {"role": "assistant", "content": [{"type": "server_tool_use", "id": "s1", "name": "web_search", "input": {}}]}
    for tail, left in (([], 1), ([search], 1), ([{"role": "assistant", "content": []}], 1), ([{"role": "system", "content": "wrap up"}], 1),
                       ([{"role": "assistant", "content": [{"type": "text", "text": "a"}]}], 2)):
        m = [u, *tail]
        AG._repair(m)
        assert len(m) == left
    AG._repair([])


def test_damaged_files_and_locked_files(api, monkeypatch, tmp_path):
    (AG.threads_dir() / "t-broken.json").write_text("{half", encoding="utf-8")
    assert AG.Thread.load("t-broken") is None and AG.list_threads() == []
    real, left = config.os.replace, [2]

    def locked(a, b):
        if left[0]:
            left[0] -= 1
            raise PermissionError("in use by OneDrive")
        real(a, b)
    monkeypatch.setattr(config.os, "replace", locked)
    api.script = [sse("Saved")]
    t = ask()
    assert json.loads(t.path.read_text(encoding="utf-8"))["last"]["status"] == "done"
    monkeypatch.setattr(AG, "replace_file", lambda a, b: (_ for _ in ()).throw(PermissionError("still in use")))
    api.script = [sse("Not saved, but answered")]
    t = ask()
    assert text_of(t) == "Not saved, but answered" and not t.running


def test_settings_from_the_page(api):
    run = server.ROUTES[("POST", "/api/agent/settings")].run
    out = run({"model": "claude-sonnet-5-6", "effort": "low", "max_cost_per_turn_usd": 1})
    assert (out["model"], out["effort"], out["max_cost_per_turn_usd"]) == ("claude-sonnet-5-6", "low", 1)
    out = run({"model": "evil", "effort": ["max"], "max_cost_per_turn_usd": 500, "bank_data": True, "max_steps": 999})
    assert (out["model"], out["effort"], out["max_cost_per_turn_usd"], out["bank_data"]) == ("claude-sonnet-5-6", "low", 1, False)
    api.script = [sse("Cheap", model="claude-sonnet-5-6")]
    t = ask()
    assert api.seen[-1]["model"] == "claude-sonnet-5-6" and t.usage["cost_usd"] == pytest.approx((1000 * 2 + 20 * 10) / 1e6)
    run({"model": "claude-haiku-5-5"})
    api.script = [sse("Cheaper", model="claude-haiku-5-5")]
    ask()
    assert "fallbacks" not in api.seen[-1]

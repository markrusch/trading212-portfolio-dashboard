"""Stopping and steering a run, with a scripted model instead of the API."""
import time
from types import SimpleNamespace as N

import pytest

from portfolio_dashboard import agent as AG, config, research_tools as RT


class Block(N):
    def to_dict(self):
        return dict(self.__dict__)


@pytest.fixture()
def model(monkeypatch, tmp_path):
    """model.script is a list of functions; each yields stream events and returns the final content blocks."""
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "_demo", True)
    AG.memory_tool()  # loads the SDK, which takes seconds the first time
    m = N(script=[], seen=[])

    class Stream:
        current_message_snapshot = N(usage=N(input_tokens=1000, output_tokens=1))

        def __init__(self, kw):
            m.seen.append([dict(x) for x in kw["messages"]])
            self.fn = m.script.pop(0)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def __iter__(self):
            self.content = yield from self.fn()

        def get_final_message(self):
            return N(content=self.content, usage=N(input_tokens=1000, output_tokens=10),
                     stop_reason="tool_use" if any(b.type == "tool_use" for b in self.content) else "end_turn")

    monkeypatch.setattr(AG, "client", lambda: N(beta=N(messages=N(stream=lambda **kw: Stream(kw)))))
    return m


def say(text, wait=0.0):
    def fn():
        yield N(type="text", text=text)
        time.sleep(wait)
        return [Block(type="text", text=text)]
    return fn


def call(name="analyze_security"):
    def fn():
        b = Block(type="tool_use", id="u1", name=name, input={"symbol": "X.DE", "position_pct": 3})
        yield N(type="content_block_stop", content_block=b)
        return [b]
    return fn


def finish(t, limit=5):
    end = time.time() + limit
    while t.running and time.time() < end:
        time.sleep(0.02)
    assert not t.running
    return time.time() - (end - limit)


def test_stop_is_immediate_while_the_model_is_silent(model):
    model.script = [say("Working on it", wait=4)]
    t = AG.start_turn(None, "hello", None)
    time.sleep(0.3)
    AG.stop_turn(t.id)
    assert finish(t) < 1
    assert t.last["status"] == "stopped" and t.usage["cost_usd"] > 0  # the words so far are kept and counted
    assert any(p.get("text") == "Working on it" for p in t.display[-1]["parts"])


def test_stop_does_not_wait_for_a_reading_tool_and_keeps_the_history_valid(model, monkeypatch):
    monkeypatch.setattr(RT, "run_tool", lambda n, a: (time.sleep(3), ("{}", False, []))[1])
    model.script = [call(), say("Next answer")]
    t = AG.start_turn(None, "hello", None)
    time.sleep(0.3)
    AG.stop_turn(t.id)
    assert finish(t) < 1
    assert t.messages[-1]["content"][0]["type"] == "tool_result"
    AG.start_turn(t.id, "go on", None)
    finish(t)
    assert t.last["status"] == "done"


def test_direction_reaches_the_model_during_a_run(model):
    model.script = [say("First answer", wait=0.5), say("Adjusted answer")]
    t = AG.start_turn(None, "hello", None)
    time.sleep(0.2)
    assert AG.steer_turn(t.id, "look at Europe")
    finish(t)
    assert "look at Europe" in str(model.seen[1][-1])
    assert [p["kind"] for p in t.display[-1]["parts"]] == ["text", "steer", "text"]
    assert not AG.steer_turn(t.id, "too late")


def test_scout_cannot_test_or_change_anything():
    names = {t["name"] for t in AG._tools({"web_search": False}, "scout")}
    assert {"search_papers", "save_paper"} <= names
    assert not names & {"test_topic", "file_idea", "move_idea", "set_trade_plan", "set_rebalance_rule"}


def test_a_run_is_released_only_after_its_last_save(model, monkeypatch):
    save, at_save = AG.Thread.save, []

    def slow(self):
        at_save.append(self.running)
        time.sleep(0.2)
        save(self)
    monkeypatch.setattr(AG.Thread, "save", slow)
    model.script = [say("First"), say("Second")]
    t = AG.start_turn(None, "hello", None)
    finish(t)
    assert t.events[-1]["type"] == "done"  # already sent, so it cannot land in the next run
    AG.start_turn(t.id, "go on", None)
    finish(t)
    assert all(at_save) and [e["type"] for e in t.events].count("done") == 1


def test_a_reply_to_the_scout_can_start_a_test(model, monkeypatch):
    asked = []
    tools = AG._tools
    monkeypatch.setattr(AG, "_tools", lambda cfg, mode="": (asked.append(mode), tools(cfg, mode))[1])
    model.script = [say("Five papers"), say("Testing")]
    t = AG.start_turn(None, "papers on winners", None, mode="scout")
    finish(t)
    AG.start_turn(t.id, "now test it", None)
    finish(t)
    assert asked == ["scout", ""]

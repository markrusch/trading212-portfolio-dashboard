import tomllib

from portfolio_dashboard import config


def test_first_run_creates_config_and_folders(tmp_path, monkeypatch):
    for name in ("DATA_DIR", "CACHE_DIR", "OUTPUT_DIR", "LOG_DIR"):
        monkeypatch.setattr(config, name, tmp_path / name)
    target = tmp_path / "config.toml"
    monkeypatch.setattr(config, "CONFIG_FILE", target)
    config.ensure_local_files()
    assert target.read_bytes() == config.CONFIG_EXAMPLE.read_bytes()
    assert (tmp_path / "LOG_DIR").is_dir()
    target.write_text("[trading212]\n")     # an existing config is never overwritten
    config.ensure_local_files()
    assert target.read_text() == "[trading212]\n"


def test_example_config_holds_only_placeholders():
    cfg = tomllib.loads(config.CONFIG_EXAMPLE.read_text(encoding="utf-8"))
    assert cfg["email"]["recipients"] == ["you@example.com"]
    assert not cfg["rebalance"]

from unittest.mock import Mock, MagicMock

import pytest
import requests

import app

VIDEO = "dQw4w9WgXcQ"
FILE = "https://api.apify.com/v2/key-value-stores/abc123/records/audio_1.m4a"


@pytest.fixture
def api(monkeypatch):
    monkeypatch.setenv("APIFY_TOKEN", "test")
    post = Mock()
    get = MagicMock()
    monkeypatch.setattr(requests, "post", post)
    monkeypatch.setattr(requests, "get", get)
    return post, get


def test_audio_only(api, tmp_path):
    post, get = api
    post.return_value.json.return_value = [
        {"resultType": "file", "fileUrl": FILE + "?signature=discard", "title": "Song", "durationSeconds": 230}
    ]
    audio = get.return_value.__enter__.return_value
    audio.status_code = 200
    audio.iter_content.return_value = [b"test", b" audio"]
    result = app._download_via_apify(VIDEO, tmp_path)
    assert result["title"] == "Song"
    assert (tmp_path / "input_audio.m4a").read_bytes() == b"test audio"
    payload = post.call_args.kwargs["json"]
    assert payload["format"] == "audio" and payload["maxMinutes"] == 10
    assert get.call_args.args == (FILE,)
    assert not get.call_args.kwargs["allow_redirects"]


@pytest.mark.parametrize(
    "item",
    [
        None,
        {"resultType": "error"},
        {"resultType": "skipped"},
        {"resultType": "file", "fileUrl": "https://example.com/audio.m4a"},
        {"resultType": "file", "fileUrl": FILE, "durationSeconds": 601},
    ],
)
def test_reject_bad_result_before_download(api, tmp_path, item):
    post, get = api
    post.return_value.json.return_value = [item]
    with pytest.raises(app.UserError):
        app._download_via_apify(VIDEO, tmp_path)
    get.assert_not_called()


def test_region_failure_uses_stand_in(monkeypatch, tmp_path):
    primary = Mock()
    primary.remote.side_effect = TimeoutError()
    backup = Mock()
    backup.remote.return_value = {"data": b"audio", "ext": ".m4a", "title": "Song"}
    monkeypatch.setattr(app, "fetch_link", primary)
    monkeypatch.setattr(app, "FETCH_STAND_INS", (backup,))
    path, title, _ = app._fetch(
        "https://www.youtube.com/watch?v=" + VIDEO, VIDEO, tmp_path
    )
    assert title == "Song" and path.endswith(".m4a")

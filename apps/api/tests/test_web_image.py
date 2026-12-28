"""The production web image guards the base path it was built for.

The base path is fixed at build, so the image refuses to start when it is
given a different one.
"""
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
WEB_DOCKERFILE = REPO_ROOT / "apps/web/Dockerfile.prod"
ENTRYPOINT = "/usr/local/bin/ff-web-entrypoint"


def _instructions() -> list[str]:
    return [
        line.strip()
        for line in WEB_DOCKERFILE.read_text().splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]


def test_web_dockerfile_runs_base_path_guard():
    instructions = _instructions()

    assert f'ENTRYPOINT ["{ENTRYPOINT}"]' in instructions
    assert 'CMD ["node", "server.js"]' in instructions
    # The guard has to be installed executable, whatever the git mode is, and
    # without COPY --chmod, which the legacy (non-BuildKit) builder refuses.
    assert not any("--chmod" in line for line in instructions)
    copy = [
        i
        for i, line in enumerate(instructions)
        if re.match(rf"COPY docker-entrypoint\.sh {re.escape(ENTRYPOINT)}$", line)
    ]
    chmod = [
        i
        for i, line in enumerate(instructions)
        if re.match(rf"RUN chmod 0?755 {re.escape(ENTRYPOINT)}$", line)
    ]
    user = [i for i, line in enumerate(instructions) if line == "USER nextjs"]
    assert len(copy) == 1 and len(chmod) == 1 and len(user) == 1
    # chmod runs as root, after the copy and before the switch to nextjs.
    assert copy[0] < chmod[0] < user[0]

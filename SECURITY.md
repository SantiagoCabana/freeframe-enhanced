# Security Policy

FreeFrame Enhanced is based on [FreeFrame](https://github.com/Techiebutler/freeframe). Report
problems found in this repository here, not to the original project.

## Reporting a Vulnerability

**Please do NOT open a public issue for security vulnerabilities.**

Report them privately through
[GitHub Security Advisories](https://github.com/SantiagoCabana/freeframe-enhanced/security/advisories/new).

Include:
- Description of the vulnerability
- Steps to reproduce
- Potential impact
- Suggested fix (if any)

## Security Practices

- Authentication uses JWT with short-lived access tokens (15 min) and refresh tokens (7 days)
- Passwords are hashed with bcrypt
- Magic codes use `secrets.randbelow()` (cryptographically secure)
- Global rate limiting (600 read / 300 write per minute per user)
- Per-endpoint rate limiting on sensitive routes (auth, share, setup)
- Share links support password protection with Redis-backed sessions
- Desktop uploads (`/hls-ingest/*`) require editor access to the project
- SSE events require project membership
- HLS streaming uses a token-authenticated proxy with directory traversal prevention
- Many records are soft-deleted first and only hard-deleted after the retention period

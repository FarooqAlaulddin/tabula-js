# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 0.7.x | yes |
| 0.5.x and older | no |

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately through
GitHub: open the repository's **Security** tab and choose **Report a vulnerability**.
Include the affected version, the browser, and the steps to reproduce.

Tabula runs entirely in the browser and performs no network requests of its own. Work
with effects outside the page must still be authorised by your server; see the fencing
rule in [docs/CONTRACT-v2.md](./docs/CONTRACT-v2.md).

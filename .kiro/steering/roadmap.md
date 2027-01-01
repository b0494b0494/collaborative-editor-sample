# Roadmap: sign-in and access over the LAN

Each phase is its own spec, approved, built and merged before the next starts.

1. `lan-https`: HTTPS entry point for the LAN, safer sign-in throttling, self-service password change, sign-in records
2. `mfa`: one-time codes from an authenticator app (TOTP), recovery codes, operator reset. Optional per account at first
3. `external-sign-in`: OpenID Connect behind the identity boundary of `user-accounts`, developed against a local mock provider. A real provider is connected only after the operator registers the app and chooses which existing account each identity belongs to. No account is created automatically

Open for phase 3: whether external sign-in also requires the one-time code.

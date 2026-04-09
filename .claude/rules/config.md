---
paths:
  - "src/config/**/*.ts"
---

# Config Rules

## RULE-007: Single Source of Truth
- `src/config/index.ts` is the ONLY file in the entire codebase that reads `process.env`
- Every env var must be read here and exported via the `config` object
- Other files import from `config` — never access `process.env` directly
- Exception: PATH/HOME/LANG for child process spawn environments

## Adding New Config Values
1. Add the env var read in `src/config/index.ts`
2. Export it through the config object with a clear name
3. Provide a sensible default where possible
4. Add it to the Configuration Reference in DOCUMENTATION.md
5. Add it to the `.env.example` if it's required

## Validation
- Required vars (no default) should throw on startup if missing
- Optional vars should have documented defaults
- Never silently fall back to empty string for required values

## Security
- Never log config values that contain secrets (tokens, keys, secrets)
- The config object is trusted internal code — no need to re-validate downstream

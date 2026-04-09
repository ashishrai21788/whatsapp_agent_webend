Enforce RULE-007: No `process.env` usage outside `src/config/index.ts`.

## Steps

1. Run: `grep -rn "process.env" src/ --include="*.ts" | grep -v "src/config/index.ts"`
2. If any matches found, report each as a violation with file:line
3. Exception: `PATH`, `HOME`, `LANG` references in child process spawn environments are allowed
4. For each violation, suggest the fix (import from `src/config/index.ts` instead)

## Output

If clean:
```
RULE-007: PASS — No process.env usage found outside src/config/index.ts
```

If violations found:
```
RULE-007: FAIL — Found N violations:
  - src/services/foo.ts:42 — process.env.GITHUB_TOKEN (use config.githubToken instead)
  - src/utils/bar.ts:15 — process.env.NODE_ENV (use config.nodeEnv instead)
```

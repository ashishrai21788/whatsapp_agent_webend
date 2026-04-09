Run TypeScript type-checking and explain any errors found.

## Steps

1. Run `npx tsc --noEmit 2>&1`
2. If no errors: report "All clear, no type errors."
3. If errors found:
   - Group errors by file
   - For each error, explain what's wrong and suggest a fix
   - Prioritize errors that would cause runtime failures
4. Do NOT auto-fix — just report and suggest

#!/bin/bash
# RULE-007: No process.env outside src/config/index.ts
# Runs after every .ts file edit

# Only check .ts files
if [[ "$CLAUDE_FILE" != *.ts ]]; then
  exit 0
fi

VIOLATIONS=$(grep -rn "process\.env\." src/ --include="*.ts" | grep -v "config/index.ts" | grep -v "// hook-exempt" || true)

if [ -n "$VIOLATIONS" ]; then
  echo "RULE-007 VIOLATION: process.env found outside src/config/index.ts"
  echo ""
  echo "$VIOLATIONS"
  echo ""
  echo "Fix: Import the value from src/config/index.ts instead."
  exit 1
fi

exit 0

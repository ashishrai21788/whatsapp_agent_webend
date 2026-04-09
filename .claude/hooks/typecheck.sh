#!/bin/bash
# Run TypeScript type-check after .ts file edits

# Only check .ts files
if [[ "$CLAUDE_FILE" != *.ts ]]; then
  exit 0
fi

# Run tsc, capture output
OUTPUT=$(npx tsc --noEmit 2>&1)
EXIT_CODE=$?

if [ $EXIT_CODE -ne 0 ]; then
  echo "TypeScript errors found:"
  echo ""
  echo "$OUTPUT" | head -30
  # Don't fail the hook — just warn
  # Change to `exit 1` if you want to block on type errors
  exit 0
fi

exit 0

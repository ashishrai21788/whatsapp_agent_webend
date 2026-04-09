#!/bin/bash
# Block edits to critical infrastructure files without explicit intent
# Runs BEFORE edit/write operations

PROTECTED_FILES=(
  "src/middleware/signatureVerifier.ts"
  "src/middleware/rateLimiter.ts"
  "src/config/index.ts"
)

for protected in "${PROTECTED_FILES[@]}"; do
  if [[ "$CLAUDE_FILE" == *"$protected" ]]; then
    echo "WARNING: You are editing a critical infrastructure file: $protected"
    echo ""
    case "$protected" in
      *signatureVerifier*)
        echo "This file handles HMAC-SHA256 webhook verification (RULE-015)."
        echo "Changes here can break ALL webhook processing."
        ;;
      *rateLimiter*)
        echo "This file handles rate limiting (RULE-013)."
        echo "Changes here can allow abuse or block all users."
        ;;
      *config/index*)
        echo "This is the ONLY file allowed to read process.env (RULE-007)."
        echo "All env vars must be exported through the config object."
        ;;
    esac
    # Allow the edit but warn — change to `exit 1` to hard-block
    exit 0
  fi
done

exit 0

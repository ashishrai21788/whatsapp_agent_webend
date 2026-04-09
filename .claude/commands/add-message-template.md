Scaffold a new WhatsApp message template.

Template name/purpose: $ARGUMENTS

## Steps

### 1. Add the template function
- File: `src/services/whatsapp/whatsappService.ts`
- Follow the existing `MSG_*` naming convention
- Keep message under 3500 chars (RULE-012 — auto-split handles overflow but keep it concise)
- Use WhatsApp markdown: `*bold*`, `_italic_`, ``` `code` ```

### 2. Template guidelines
- Start with a clear header/emoji indicator matching existing style
- Include actionable information
- End with clear next steps or expected user actions
- Use `\n` for line breaks, not template literals with actual newlines (match existing pattern)

### 3. Wire it up
- Identify which state or pipeline step should send this message
- Add the `sendMessage(phone, MSG_NEW_TEMPLATE(...))` call
- Ensure it's wrapped in the never-throw pattern (sendMessage already handles this)

### 4. Type-check
- Run `npx tsc --noEmit`

# ARCH DECISION: Sandbox container for running Claude Code. Non-root user (RULE-014).
# This image is used with --network none --memory 1g --cpus 1 --rm at runtime.

FROM node:20-slim

# Install Claude Code CLI
RUN npm install -g @anthropic-ai/claude-code

# Create non-root user (RULE-014: USER agent uid 1001)
RUN groupadd -g 1001 agent && \
    useradd -u 1001 -g agent -m -s /bin/bash agent

# Create workspace and .claude auth directories
# .claude dir is mount target for subscription auth (OAuth tokens)
RUN mkdir -p /workspace && chown agent:agent /workspace && \
    mkdir -p /home/agent/.claude && chown agent:agent /home/agent/.claude

USER agent
WORKDIR /workspace

ENTRYPOINT []
CMD ["bash"]

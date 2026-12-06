# A container agent's image (containerrun.mjs): Claude Code for its turns, and the gate (node /opt/jarvis/gate.mjs)
# that is the only way out of its network. Adapted from personal-bots (server/box/cli/Dockerfile, MIT).
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ripgrep ca-certificates procps \
 && rm -rf /var/lib/apt/lists/*

ARG CLAUDE_CODE_VERSION=2.1.330
LABEL jarvis.claude-version=${CLAUDE_CODE_VERSION}
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} \
 && npm cache clean --force

RUN groupadd --gid 10001 agent \
 && useradd --uid 10001 --gid 10001 --home-dir /home/agent --create-home --shell /bin/bash agent

COPY gate.mjs /opt/jarvis/gate.mjs
RUN chmod 0755 /opt/jarvis && chmod 0644 /opt/jarvis/gate.mjs

ENV CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    DISABLE_AUTOUPDATER=1

USER agent
WORKDIR /home/agent

CMD ["node", "/opt/jarvis/gate.mjs"]

#!/bin/zsh
# Double-click to add a school or hospital to SPAI and get its admin's invite link.
cd "$(dirname "$0")"
export SPAI_SERVER=https://spai-server.juanadams347.workers.dev
export SPAI_OPERATOR_KEY="$(node -p "require('./.secrets.local.json').OPERATOR_KEY")"
node scripts/admin.mjs add-school
echo ""
read -k 1 "?Press any key to close."

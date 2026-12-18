#!/bin/zsh
# Double-click to permanently delete a school and everything in it (asks you to confirm).
cd "$(dirname "$0")"
export SPAI_SERVER=https://spai-server.juanadams347.workers.dev
export SPAI_OPERATOR_KEY="$(node -p "require('./.secrets.local.json').OPERATOR_KEY")"
node scripts/admin.mjs delete-school
echo ""
read -k 1 "?Press any key to close."

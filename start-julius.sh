#!/usr/bin/env zsh
set -e
cd "$(dirname "$0")"

if [ ! -d "node_modules" ]; then
  echo "Installing dependencies..."
  npx -y pnpm@10 install
fi

echo "Starting Julius at http://localhost:3000 ..."
exec npm run dev

#!/usr/bin/env bash
# Makes, inside the folder given as its one argument, the bare repositories the git import tests clone (Task 42),
# with git commands only and no network. It writes nothing outside that folder:
#   app.git          two commits, each tagged, the second holding:
#                      microapp/lobby.json, microapp/page.html   a valid microapp in a subfolder
#                      microapp/escape                           a symbolic link to outside/secret.txt, out of the repository
#                      .gitattributes                            names the filter "marker" for every .html file
#                      vendor/lib                                a submodule, whose source is lib.git
#   lib.git          the submodule's own repository, holding lib.txt
#   template/hooks/post-checkout   a hook that writes markers/hook-ran; a test points a template folder or a hook path here
#   filter/smudge                  the filter's command, which writes markers/filter-ran; a test defines the filter with it
#   outside/                       where the link points; the test writes secret.txt there
#   markers/                       empty
set -euo pipefail

if [ $# -ne 1 ] || [ ! -d "$1" ]; then
  echo "usage: make-repos.sh <an existing temp folder>" >&2
  exit 2
fi
root=$(cd "$1" && pwd -P)

# Only the settings given here: no system or personal git settings shape the fixtures.
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
g() {
  git -c user.name=Fixture -c user.email=fixture -c init.defaultBranch=main -c core.hooksPath=/dev/null \
    -c protocol.file.allow=always "$@"
}

mkdir -p "$root/template/hooks" "$root/filter" "$root/outside" "$root/markers" "$root/work"

cat > "$root/template/hooks/post-checkout" <<EOF
#!/bin/sh
touch '$root/markers/hook-ran'
EOF
cat > "$root/filter/smudge" <<EOF
#!/bin/sh
touch '$root/markers/filter-ran'
exec cat
EOF
chmod +x "$root/template/hooks/post-checkout" "$root/filter/smudge"

# The submodule's source.
g init --quiet "$root/work/lib"
echo "A file of the submodule." > "$root/work/lib/lib.txt"
g -C "$root/work/lib" add lib.txt
g -C "$root/work/lib" commit --quiet -m "lib"
g clone --quiet --bare "$root/work/lib" "$root/lib.git"

# The microapp's repository: a first commit and tag, then the microapp and everything a clone must not act on.
app="$root/work/app"
g init --quiet "$app"
echo "A repository holding a microapp." > "$app/README.md"
g -C "$app" add README.md
g -C "$app" commit --quiet -m "first"
g -C "$app" tag first

mkdir "$app/microapp"
cat > "$app/microapp/lobby.json" <<'EOF'
{
  "id": "from-git",
  "name": "From git",
  "version": "1.0.0",
  "description": "A fixture microapp in a subfolder of a git repository.",
  "page": "page.html",
  "permissions": []
}
EOF
echo "<!doctype html><title>From git</title>" > "$app/microapp/page.html"
ln -s "$root/outside/secret.txt" "$app/microapp/escape"
echo "*.html filter=marker" > "$app/.gitattributes"
g -C "$app" submodule --quiet add "file://$root/lib.git" vendor/lib
g -C "$app" add .gitattributes microapp
g -C "$app" commit --quiet -m "the microapp"
g -C "$app" tag second
g clone --quiet --bare "$app" "$root/app.git"

rm -rf "$root/work"

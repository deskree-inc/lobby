cd;f(){ find "$p" \( -name node_modules -o -name .venv -o -name Pods -o -name target \) -prune "$@" -exec du -sk {} +|awk '{s+=$1}END{print+s}';};g(){ git -C "$p" "$@";}
l=$(grep -Hom1 '"cwd":"[^"]*"' .claude/projects/*/*.jsonl .codex/sessions/*/*/*/*.jsonl);echo "$l"
echo "$l"|cut -d'"' -f4|sort -u|while read p;do g worktree list --porcelain|cut -c10-|sed q|grep .||echo "$p";done|sort -ur|while read p;do case $q in "$p"/*)continue;esac;q=$p;[ -d "$p" -a "$p" != ~ ]||continue
echo "P$(printf '\t%s' "$p" $(du -sk "$p"|cut -f1) $(f -type d) $(f -o -type d \( -name .next -o -name dist -o -name build -o -name out -o -name .turbo \) -prune) $(g log -1 --format=%ct||stat -f %m "$p") "$(g rev-list --count --branches --not --remotes)")";done
du -sk .npm .cache .rustup .codex .claude/projects Library/{pnpm,Containers/com.docker.docker,Developer/{CoreSimulator,Xcode/DerivedData},Application\ Support/{Claude{,/vm_bundles},Codex},Caches/{CocoaPods,pnpm,electron,pip,Homebrew,ms-playwright}}

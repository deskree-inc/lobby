cd;s(){ xargs -0 du -sk|awk '{s+=$1}END{print s+0}';};g(){ git -C "$p" "$@";}
d='( -name node_modules -o -name .venv -o -name Pods -o -name target )'
l=$(grep -Hom1 '"cwd":"[^"]*"' .claude/projects/*/*.jsonl .codex/sessions/*/*/*/*.jsonl);echo "$l"
echo "$l"|cut -d'"' -f4|sort -u|while read -r p;do r=$(g worktree list --porcelain|cut -c10-|sed q);echo "${r:-$p}";done|sort -ur|while read -r p;do case $q in "$p"/*)continue;esac;q=$p;case $p in ~|~/Library/*)continue;esac;[ -d "$p" ]||continue
printf P;printf '\t%s' "$p" $(du -sk "$p"|cut -f1) $(find "$p" $d -prune -type d -print0|s) $(find "$p" $d -prune -o -type d \( -name .next -o -name dist -o -name build \) -prune -print0|s) $(g log -1 --format=%ct||stat -f %m "$p") $(g worktree list|wc -l) "$(g rev-list --count --branches --not --remotes)";echo;done
du -sk .npm .cache .rustup .codex .claude/projects Library/{pnpm,Containers/com.docker.docker,Developer/{CoreSimulator,Xcode/DerivedData},Application\ Support/{Claude,Claude/vm_bundles,Codex},Caches/{CocoaPods,pnpm,pip,Homebrew,ms-playwright}}|sed 's/^/K	/'

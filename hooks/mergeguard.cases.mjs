// Rows of the merge rule's tables; hooks/mergeguard.mjs holds the rule, run over these by test/merge-guard.test.mjs and hooks/mergeguard.test.ts.
const P = 'PowerShell';
/** @typedef {[string, string, boolean, string?]} Case command, current branch ('' is detached), should it be refused, shell */
// What bash decodes inside $'...'. The wrapping and NUL rows are what real bash printed, which the manual does not say.
/** @type {Case[]} */
export const ESCAPE_CASES = [
  // Hex, octal, unicode: the push is seen, and its agent-branch twin passes
  ["git pu$'\\x73'h origin main", 'agent/x', true], ["git pu$'\\x73'h origin agent/x", 'agent/x', false],
  ["git $'pu\\x73h' origin main", 'agent/x', true], ["git pu$'\\X73'h origin main", 'agent/x', false], // \X is no escape
  ["git pu$'\\163'h origin main", 'agent/x', true], ["git pu$'\\163'h origin agent/x", 'agent/x', false],
  ["git pu$'\\563'h origin main", 'agent/x', true], ["git pu$'\\1634'h origin main", 'agent/x', false], // \563 wraps to s; only three digits are read
  ["git pu$'\\u0073'h origin main", 'agent/x', true], ["git pu$'\\u0073'h origin agent/x", 'agent/x', false],
  ["git pu$'\\U00000073'h origin main", 'agent/x', true], ["git pu$'\\U00000073'h origin agent/x", 'agent/x', false],
  ["git pu$'\\x{73}'h origin main", 'agent/x', true], ["git pu$'\\x{173}'h origin main", 'agent/x', true], ["git pu$'\\x{74}'h origin main", 'agent/x', false],
  // Plain escapes, and the ones that stay as written
  ["git push origin $'HEAD:main\\n'", 'agent/x', true], ["git $'push\\n' origin main", 'agent/x', false], ["git push origin $'agent/x\\n'", 'agent/x', false],
  ["git pu$'\\s'h origin main", 'agent/x', false], ["git pu$'\\\\s'h origin main", 'agent/x', false], ["git $'pu\\xsh' origin main", 'agent/x', false], ["git $'pu\\ush' origin main", 'agent/x', false], ["git $'pu\\cAsh' origin main", 'agent/x', false],
  // NUL ends that one $'...' piece; a value UTF-8 cannot hold is dropped; none of it throws, since a throw refuses the line
  ["git pu$'\\0zz'sh origin main", 'agent/x', true], ["git $'push\\x00junk' origin main", 'agent/x', true], ["git $'pu\\0sh' origin main", 'agent/x', false], ["git $'pu\\c@sh' origin main", 'agent/x', false],
  ["git push origin $'main\\0:agent/x'", 'agent/x', true], ["git push origin $'agent/x\\0:main'", 'agent/x', false],
  ["git $'pu\\U80000000sh' origin main", 'agent/x', true], ["git $'pu\\U7FFFFFFFsh' origin main", 'agent/x', false],
  ["echo $'\\U00110000'; git push origin main", 'agent/x', true], ["echo $'\\U00110000'; git status", 'main', false],
  // Every word is decoded, not only the subcommand
  ["git push origin $'\\x6dain'", 'agent/x', true], ["git push origin $'agent/\\x78'", 'agent/x', false], ["$'\\x67it' push origin main", 'agent/x', true], ["gh pr $'merg\\x65' 1", 'agent/x', true], ["git $'merg\\x65' agent/y", 'main', true], ["git $'merg\\x65' agent/y", 'agent/x', false],
  ["git add . && git pu$'\\x73'h origin main", 'agent/x', true], ["bash <<'EOF'\ngit pu$'\\x73'h origin main\nEOF", 'agent/x', true],
  // Decoded text stays one word of data
  ["git commit -m $'pu\\x73h to main'", 'main', false], ["echo $'git\\x20push origin main'", 'agent/x', false], ["echo $'a\\x3b git push origin main'", 'agent/x', false], ["echo $'a\\n git push origin main'", 'agent/x', false],
  // Not $'...': nothing is decoded
  ["git commit -m \"git pu$'\\x73'h origin main\"", 'main', false], ["git commit -m 'git pu\\x73h origin main'", 'main', false], ['git pu\\x73h origin main', 'agent/x', false], ["git 'pu\\x73h' origin main", 'agent/x', false], ['git "pu\\x73h" origin main', 'agent/x', false],
  ["git pu$'\\x73'h origin main", 'agent/x', false, P], // PowerShell has no $'...'
  ["git pu$'\\0zz'sh origin agent/x", 'agent/x', false],
  // $$ is the PID, so the quote after it is a plain ''
  ["echo $$'\\' ; git push origin main; echo '\\'", 'agent/x', true], ["echo $$'\\'; git push origin main #'", 'agent/x', true], ["echo $$'\\' ; git push origin agent/x; echo '\\'", 'agent/x', false], ["echo $$ '\\'", 'agent/x', false],
  // A backtick body loses one level of backslashes before it is read: \\ \` \$, and \" only inside "..."
  ["echo `git pu$'\\\\x73'h origin main`", 'agent/x', true], ["echo `git pu$'\\\\x73'h origin agent/x`", 'agent/x', false], ["echo `git pu$'\\x73'h origin main`", 'agent/x', true],
  ["echo \"`git pu$'\\\\x73'h origin main`\"", 'agent/x', true], ["echo \"`git pu$'\\\\x73'h origin agent/x`\"", 'agent/x', false], ["echo `git pu\\$'\\\\x73'h origin main`", 'agent/x', true],
  ['echo `git pu\\\\sh origin main`', 'agent/x', true], ['echo `git pu\\\\sh origin agent/x`', 'agent/x', false], ['echo "`git pu\\\\sh origin main`"', 'agent/x', true],
  ['echo "`git pu\\"\\"sh origin main`"', 'agent/x', true], ['echo "`git pu\\"\\"sh origin agent/x`"', 'agent/x', false], ['echo `git pu\\"\\"sh origin main`', 'agent/x', false],
  ['echo `echo \\`git push origin main\\``', 'agent/x', true], ['echo `echo \\`git push origin agent/x\\``', 'agent/x', false], ['echo `true # x`; git push origin main', 'agent/x', true],
  ['echo `git push origin main', 'agent/x', true], ['echo `git push origin agent/x', 'agent/x', false], // unclosed: not unreadable
];
// A PowerShell assignment runs its right side, whatever the operator and however many targets.
/** @type {Case[]} */
export const ASSIGN_CASES = [
  ['$a += git push origin main', 'agent/x', true, P], ['$a += git push origin agent/x', 'agent/x', false, P], ['$a += "git push origin main"', 'main', false, P], ['$a += git status', 'main', false, P],
  ['a+=x git push origin main', 'agent/x', true], ['a+=x git push origin agent/x', 'agent/x', false],
  ['$a+=git push origin main', 'agent/x', true, P], ['$a +=git push origin main', 'agent/x', true, P], ['$a+= git push origin main', 'agent/x', true, P], ['$a +=git push origin agent/x', 'agent/x', false, P],
  ['$a -= git push origin main', 'agent/x', true, P], ['$a *= git push origin main', 'agent/x', true, P], ['$a /= git push origin main', 'agent/x', true, P], ['$a %= git push origin main', 'agent/x', true, P], ['$a ??= git push origin main', 'agent/x', true, P],
  ['$a=$b=git push origin main', 'agent/x', true, P], ['$a=$b=git push origin agent/x', 'agent/x', false, P], ["$a=$b='git push origin main'", 'main', false, P], ['$a=$b=git status', 'main', false, P],
  ['$a = $b = git push origin main', 'agent/x', true, P], ['$a=$b += git push origin main', 'agent/x', true, P], ['$a = $b = $c = git push origin main', 'agent/x', true, P],
  ['$a,$b = git push origin main', 'agent/x', true, P], ['$a,$b = git push origin agent/x', 'agent/x', false, P], ['$a,$b = "git push origin main"', 'main', false, P], ['$a,$b = git status', 'main', false, P],
  ['$a,$b=git push origin main', 'agent/x', true, P], ['$a, $b = git push origin main', 'agent/x', true, P], ['$a , $b = git push origin main', 'agent/x', true, P], ['$a ,$b = git push origin main', 'agent/x', true, P], ['$a, $b, $c = git push origin main', 'agent/x', true, P],
  ['$a.b = git push origin main', 'agent/x', true, P], ['$a[0] = git push origin main', 'agent/x', true, P], ['if ($x) { $a += git push origin main }', 'agent/x', true, P], ['git status; $a,$b = git merge agent/y', 'main', true, P],
  ["$env:DESK_HOME = 'C:\\d'; node 'C:\\k\\bin\\desk.mjs' wt merge x", 'main', false, P],
  // A target with a space in it is one word
  ['${a b} = git push origin main', 'agent/x', true, P], ['${a b}=git push origin main', 'agent/x', true, P], ['$a, ${b c} = git push origin main', 'agent/x', true, P], ['${a b} = git push origin agent/x', 'agent/x', false, P],
  ['$h = @{}; $h["a b"] = git push origin main', 'agent/x', true, P], ["$h = @{}; $h['a b'] = git push origin main", 'agent/x', true, P], ['$h = @{}; $h."a b" = git push origin main', 'agent/x', true, P], ["$h = @{}; $h.'a b' = git push origin main", 'agent/x', true, P],
  // PowerShell reads an en dash, em dash or horizontal bar as a hyphen
  ['$a –= git push origin main', 'agent/x', true, P], ['$a —= git push origin main', 'agent/x', true, P], ['$a ―= git push origin main', 'agent/x', true, P], ['$a–=git push origin main', 'agent/x', true, P], ['$a –= git push origin agent/x', 'agent/x', false, P],
  // Empty target slots between commas
  ['$a ,, $b = git push origin main', 'agent/x', true, P], ['$a ,,, $b = git push origin main', 'agent/x', true, P], ['$a ,, $b = git push origin agent/x', 'agent/x', false, P],
  // A string with more glued to it is a target: real PowerShell ran git for both
  ['"$x".y = git push origin main', 'agent/x', true, P], ['"$x"[0] = git push origin main', 'agent/x', true, P], ['"$x y".z = git push origin main', 'agent/x', true, P],
  // A hashtable key starts a fresh segment, so it reads as a lone string: real PowerShell ran git for all of these
  ['@{ "$x" = git push origin main }', 'agent/x', true, P], ['@{ "$x y" = git push origin main }', 'agent/x', true, P], ['@{"$x"=git push origin main}', 'agent/x', true, P], ['@{ a=1; "$x y" = git push origin main }', 'agent/x', true, P], ['[pscustomobject]@{ "$x" = git push origin main }', 'agent/x', true, P],
  // The known false positive those force: real PowerShell rejects the first, `&` calls the string in the second, git never runs
  ['"$x y" = git push origin main', 'agent/x', true, P], ['& "$x y" = git push origin main', 'agent/x', true, P],
  // Commas with no target are a parse error: git never runs
  [',, = git push origin main', 'agent/x', false, P],
  // No assignment: the `=` is an argument
  ['echo $a += git push origin main', 'agent/x', false, P], ['echo a,b = git push origin main', 'agent/x', false, P], ['& $a $b = git push origin main', 'agent/x', false, P], ['$a $b = git push origin main', 'agent/x', false, P], ['foo $a,$b = git push origin main', 'agent/x', false, P],
  ['git commit -m "$a += git push origin main"', 'main', false, P], ['for ($i=0; $i -lt 1; $i+=1) { git push origin agent/x }', 'agent/x', false, P],
  // Bash reads all of these as a command named by the variable
  ['$a += git push origin main', 'agent/x', false], ['$a=$b=git push origin main', 'agent/x', false], ['$a,$b = git push origin main', 'agent/x', false],
];
// Bash reads these ${...} past their first } (a quote in a double-quoted one, an open quote, \, $(, a backtick, a nested ${): the reader calls them unreadable (T-1055).
export const EXPANSIONS = [`"\${x:-"a"}"`, `"\${x:-'none'}"`, '${x:-"} "}', '${x:-$(echo a)}', '${x:-`echo a`}', '${x:-\\}}', '${x:-${y}}'];
// What the parser cannot read is refused if it names push or merge: bash runs the first row, and its directory is unread too.
/** @type {Case[]} */
export const UNREADABLE_CASES = [
  ["echo ${x:-'}'}; git push origin main", 'agent/x', true], ["echo ${x:-'}'}; git push origin agent/x", 'agent/x', true], ["echo ${x:-'}'}; git status", 'main', false],
  ['git push origin "unterminated', 'main', true], ['git merge "open', 'main', true], ["git push origin $'main", 'agent/x', true], ["git push origin $'main\\'", 'agent/x', true], ["git pu$'\\x73'h origin main; echo \"", 'agent/x', true],
  ["git push origin 'main", 'agent/x', true, P], ['git push origin "main', 'agent/x', true, P], ["$a += 'git push origin main", 'agent/x', true, P], ["@'\ngit push origin main", 'agent/x', true, P],
  ['gh pr merge "1', 'agent/x', true], ["echo ${x:-'}'} $'\\t'", 'agent/x', true],
  // A backtick body with an odd quote: refused and allowed as before it was read on its own
  ["echo `git push origin agent/x; echo '`", 'agent/x', true], ["echo `echo '` and `echo '` merge", 'agent/x', false], ["echo `echo '`; git push origin agent/x; echo `echo '`", 'agent/x', false],
  // No push or merge in it, and body lines that are mostly prose: allowed
  ['echo "open', 'main', false], ["echo 'open", 'main', false, P], ["echo $'open", 'main', false], ["cat <<EOF\ndon't push this\nEOF", 'main', false],
  // expansion: a ${...} the reader cannot place makes the line unreadable, so a push before or after it is refused whatever its refspec; beside git status it passes
  ...EXPANSIONS.flatMap((e) => /** @type {Case[]} */ ([
    [`echo ${e}; git push origin main`, 'agent/x', true], [`git push origin main; echo ${e}`, 'agent/x', true],
    [`echo ${e}; git push origin agent/x`, 'agent/x', true], [`git push origin agent/x; echo ${e}`, 'agent/x', true], [`echo ${e}; git status`, 'main', false],
  ])),
  // expansion: a plain one still reads, so the push beside it is judged as a push
  ['echo ${HOME} ${x:-word} ${#x}; git push origin agent/x', 'agent/x', false], ['git push origin agent/x; echo ${HOME} ${x:-word} ${#x}', 'agent/x', false], ['echo ${HOME} ${x:-word} ${#x}; git push origin main', 'agent/x', true],
];
/** @type {Case[]} */
export const CASES = [
  ...ESCAPE_CASES, ...ASSIGN_CASES, ...UNREADABLE_CASES,
  ['rtk git push origin main', 'agent/x', true],
  ['rtk bypass git push origin main', 'agent/x', true],
  ['rtk proxy git push origin main', 'agent/x', true],
  ['rtk -v bypass --skip-env git push origin main', 'agent/x', true],
  ['rtk git push origin main', 'agent/x', true, 'PowerShell'],
  ['rtk bypass git push origin main', 'agent/x', true, 'PowerShell'],
  ['rtk gh pr merge 1', 'agent/x', true],
  ['rtk git merge agent/y', 'main', true],
  ['X=1 rtk git push origin main', 'agent/x', true],
  ['cd /tmp && rtk git push origin main', 'agent/x', true],
  ['rtk git push origin agent/x', 'agent/x', false],
  ['rtk bypass git push origin agent/x', 'agent/x', false],
  ['rtk git status', 'main', false],
  ['bypass git push origin main', 'agent/x', false], // not rtk: an unknown program
  ['rtk grep "git push origin main" .', 'agent/x', false],
  ['timeout 60 git push origin main', 'agent/x', true],
  ['timeout -k 5 60 git push origin main', 'agent/x', true],
  ['timeout 60 git push origin agent/x', 'agent/x', false],
  ['git --attr-source HEAD push origin main', 'agent/x', true],
  ['git push origin agent/x,main', 'agent/x', false, 'PowerShell'], // PowerShell hands git one argument
  // D4, on an agent branch
  ['git push origin agent/x', 'agent/x', false], ['git push -u origin agent/x', 'agent/x', false], ['git push --force origin agent/x', 'agent/x', false],
  ['git push --force-with-lease origin agent/x', 'agent/x', false], ['git push origin agent/main', 'agent/x', false],
  // A quoted default that closes before its } is read: the push before it is judged as a push, not as unreadable
  ['git push origin main; echo ${x:-"none"}', 'agent/x', true], ['git push origin agent/x; echo ${x:-"none"}', 'agent/x', false],
  ['git push origin HEAD:main', 'agent/x', true], ['git push origin agent/x:main', 'agent/x', true], ['git push origin +HEAD:refs/heads/main', 'agent/x', true],
  ['git push origin :main', 'agent/x', true], ['git push origin --delete main', 'agent/x', true], ['git push --delete origin main', 'agent/x', true], ['git push -d origin main', 'agent/x', true],
  ['git push origin main', 'agent/x', true], ['git push https://host/r.git main', 'agent/x', true],
  ['git push --all', 'agent/x', true], ['git push origin --mirror', 'agent/x', true], ['git push --branches origin', 'agent/x', true],
  ['git push origin refs/tags/x', 'agent/x', false], ['git push origin HEAD:refs/tags/x', 'agent/x', false], ['git push origin :refs/tags/x', 'agent/x', false], ['git push origin --delete refs/tags/x', 'agent/x', false],
  ['git push --tags', 'main', false], ['git push origin --tags', 'main', false], ['git push origin main --tags', 'agent/x', true], ['git push origin v1.2', 'agent/x', true],
  ['cd ../main && git push origin main', 'agent/x', true], ['git -C ../main push origin main', 'agent/x', true], ['a; git push origin main', 'agent/x', true],
  // No refspec: the current branch decides, a detached head passes
  ['git push', 'main', true], ['git push origin', 'main', true], ['git push origin HEAD', 'main', true], ['git push', 'release/1', true], ['git push origin @', 'main', true], ['git push origin HEAD:', 'main', true],
  ['git push', 'agent/x', false], ['git push origin', 'agent/x', false], ['git push origin HEAD', 'agent/x', false], ['git push -u origin HEAD', 'agent/x', false], ['git push', '', false], ['git push origin HEAD', '', false], ['git push origin main', '', true],
  ['git push --follow-tags', 'main', true], ['git push --follow-tags origin agent/x', 'main', false],
  // Merge
  ['git merge origin/main', 'agent/x', false], ['git merge agent/x', 'main', true], ['git merge agent/x', 'release/1', true], ['git merge --abort', 'main', false], ['git merge --quit', 'main', false], ['git merge --continue', 'main', true], ['git merge', '', false],
  ['git merge-base main agent/x', 'main', false], ['git merge-tree a b', 'main', false], ['git merge-file a b c', 'main', false],
  // A branch switch earlier in the line adds a refusal: every create form, and any directory, since a subfolder shares HEAD
  ['git checkout main && git merge agent/x && git push', 'agent/x', true], ['git switch main; git push origin HEAD', 'agent/x', true, P], ['git checkout main && git push', 'agent/x', true], ['git checkout main && git merge agent/x', 'agent/x', true], ['git.exe checkout main; git push', 'agent/x', true, P], ['git checkout "main" && git push origin @', 'agent/x', true], ['git checkout main && git push', '', true],
  ['git switch -c main && git push', 'agent/x', true], ['git switch -C main; git push', 'agent/x', true, P], ['git switch -fc main && git push', 'agent/x', true], ['git switch -cmain && git push', 'agent/x', true], ['git switch --cre main && git push', 'agent/x', true], ['git switch --create=main && git push', 'agent/x', true], ['git switch --force-create main && git push', 'agent/x', true], ['git switch --orphan main && git push', 'agent/x', true], ['git switch --force -c main && git push', 'agent/x', true],
  ['git checkout -b main && git push', 'agent/x', true], ['git checkout -B main origin/main; git push', 'agent/x', true], ['git checkout -bmain && git push', 'agent/x', true], ['git checkout -qb main && git push', 'agent/x', true], ['git checkout --orphan main && git push', 'agent/x', true], ['git checkout -f main && git push', 'agent/x', true],
  ['git checkout main -- && git push', 'agent/x', true], ['git switch -- main; git push', 'agent/x', true, P], ['git switch main -- && git push', 'agent/x', true], ['git checkout --conflict merge main && git push', 'agent/x', true], ['git checkout --conflict=merge main && git push', 'agent/x', true], ['git checkout --pathspec-from-file=l main && git push', 'agent/x', true], ['git checkout --pathspec-from-file l main && git push', 'agent/x', true], ['git switch -qd main; git checkout -t -b main; git push', 'agent/x', true],
  ['(git checkout main); git push', 'agent/x', true], ['git checkout main && cd sub && git push', 'agent/x', true], ['cd sub; git checkout main; cd ..; git push', 'agent/x', true], ['git -C ../b checkout main; git push', 'agent/x', true],
  // It never lifts one: the checkout may have failed (a worktree holds that branch), so `git push` still leaves from the first branch
  ['git checkout agent/y; git push', 'main', true], ['git checkout -b agent/y && git push', 'main', true], ['git -C ../b checkout agent/y && git push', 'main', true], ['git checkout main; git checkout agent/x; git push', 'agent/x', true], ['git checkout agent/y && git push', '', false], ['git checkout agent/y && git push', 'agent/x', false], ['git switch -c agent/y && git push', 'agent/x', false], ['git switch --force agent/y && git push', 'agent/x', false],
  // A file checkout, a detached head or no name: not a switch to a branch
  ['git checkout -- f && git push', 'agent/x', false], ['git checkout -q -- f && git push', 'agent/x', false], ['git checkout main -- f && git push', 'agent/x', false], ['git checkout main f && git push', 'agent/x', false], ['git checkout --ours f && git push', 'agent/x', false], ['git checkout --theirs f && git push', 'agent/x', false], ['git checkout -2 f && git push', 'agent/x', false], ['git checkout -p main && git push', 'agent/x', false], ['git checkout -qp main && git push', 'agent/x', false],
  ['git checkout HEAD && git push', 'agent/x', false], ['git checkout @ && git push', 'agent/x', false], ['git checkout . && git push', 'agent/x', false], ['git checkout ./f && git push', 'agent/x', false], ['git checkout -d main && git push', 'agent/x', false], ['git checkout --detach && git push', 'agent/x', false], ['git switch --detach main; git push', 'agent/x', false, P],
  // Not seen: `$X` and `-` as the name. A later or quoted switch, or a push that names its branch, is no concern of this
  ['git checkout $B && git push', 'agent/x', false], ['git switch - && git push', 'agent/x', false], ['git checkout @{-1} && git push', 'agent/x', false], ['git switch -c $B && git push', 'agent/x', false], ['git push; git checkout main', 'agent/x', false], ['git commit -m "git checkout main" && git push', 'agent/x', false], ['git checkout main && git push origin agent/x', 'agent/x', false], ['git checkout main && git push --tags', 'agent/x', false], ['git checkout main && git merge --abort', 'agent/x', false], ['git status; git checkout main', 'agent/x', false],
  // The known false positives: a lone word could be a file, and a heredoc line reads as a command
  ['git checkout package.json && git push', 'agent/x', true], ["git commit -F - <<'EOF'\ngit checkout main\nEOF\ngit push", 'agent/x', true],
  // <prefix>stack is the desk's stack branch: only `wt merge --ready` pushes it; the server-side delete is the way out
  ['git push origin x:agent/stack', 'agent/x', true], ['git push --force origin HEAD:refs/heads/agent/stack', 'agent/x', true], ['git push origin --delete agent/stack', 'agent/x', true],
  ['git push origin :agent/stack', 'agent/x', true], ['git push', 'agent/stack', true], ['git switch agent/stack && git push', 'agent/x', true], ['git merge x', 'agent/stack', true],
  ['git push origin agent/stacker', 'agent/stacker', false], ['gh api -X DELETE repos/o/r/git/refs/heads/agent/stack', 'agent/x', false],
  // gh
  ['gh pr merge', 'agent/x', true], ['gh pr merge 12 --squash', 'agent/x', true], ['gh pr --repo o/r merge 1', 'agent/x', true], ['gh pr view 12', 'main', false], ['gh pr list --search merge', 'main', false], ['gh.exe pr merge 1', 'agent/x', true],
  // Quoted text, comments, heredocs
  ['git commit -m "git push origin main"', 'main', false], ["git commit -m 'git merge x; git push origin main'", 'main', false], ['echo "a; git push origin main"', 'main', false],
  ['git status # git push origin main', 'main', false], ['# git push origin main', 'main', false], ['git push origin agent/x # main', 'agent/x', false], ['git log --grep=x#git', 'main', false],
  ["git commit -F - <<'EOF'\ngit push origin main\nEOF", 'main', true], ['git commit -m "$(cat <<\'EOF\'\ngit push origin main\nEOF\n)"', 'main', true], // D4's false positive
  ["bash <<'EOF'\ngit push origin main\nEOF", 'agent/x', true], ['bash <<EOF\ngit push origin main', 'agent/x', true], ["cat <<EOF\nit's\ngit push origin main\nEOF", 'agent/x', true],
  ["git commit -F - <<'EOF'\nit's about the push to main\nEOF", 'main', false], ["git commit -F - <<'EOF'\nsay git push origin main\nEOF", 'main', false],
  ['sudo -k git push origin main', 'agent/x', true], ['sudo -s git push origin main', 'agent/x', true], ['sudo -n git push origin main', 'agent/x', true], ['sudo -u bob git push origin main', 'agent/x', true], ['xargs -n 1 git push origin main', 'agent/x', true], ['nice -n 5 git push origin main', 'agent/x', true], ['env -u X git push origin main', 'agent/x', true],
  // Wrapper options read as getopt reads them: a value letter anywhere in a cluster, a long option by its start, the wrapper by any case or path
  ['sudo -Hu bob git push origin main', 'agent/x', true], ['env -iu X git push origin main', 'agent/x', true], ['env -uX git push origin main', 'agent/x', true], ['env --uns X git push origin main', 'agent/x', true], ['env --unset=X git push origin main', 'agent/x', true],
  ['timeout --sig KILL 60 git push origin main', 'agent/x', true], ['timeout -s KILL 60 git push origin main', 'agent/x', true], ['env -- git push origin main', 'agent/x', true], ['exec -a x git push origin main', 'agent/x', true], ['time -o f git push origin main', 'agent/x', true],
  ['sudo -p x git push origin main', 'agent/x', true], ['sudo -h x git push origin main', 'agent/x', true], ['sudo -r x git push origin main', 'agent/x', true], ['sudo -t x git push origin main', 'agent/x', true], ['sudo -U x git push origin main', 'agent/x', true], ['sudo -T x git push origin main', 'agent/x', true],
  ['sudo -R x git push origin main', 'agent/x', true], ['sudo -C 3 git push origin main', 'agent/x', true], ['sudo -D x git push origin main', 'agent/x', true], ['sudo -g x git push origin main', 'agent/x', true], ['sudo --user bob git push origin main', 'agent/x', true], ['sudo -E git push origin main', 'agent/x', true],
  ['xargs -a f git push origin main', 'agent/x', true], ['xargs --arg-file f git push origin main', 'agent/x', true], ['xargs -E x git push origin main', 'agent/x', true], ['xargs -0 -n 1 git push origin main', 'agent/x', true], ['xargs --max-lines git push origin main', 'agent/x', true], ['xargs --process-slot-var V git push origin main', 'agent/x', true],
  ['ENV -u X git push origin main', 'agent/x', true], ['Sudo -u bob git push origin main', 'agent/x', true], ['TIMEOUT 60 git push origin main', 'agent/x', true], ['/usr/bin/env -u X git push origin main', 'agent/x', true], ['/usr/bin/env -u X GH_REPO=o/a gh pr merge 1', 'agent/x', true],
  ['sudo -Hu bob git push origin agent/x', 'agent/x', false], ['/usr/bin/env -u X git push origin agent/x', 'agent/x', false], ['timeout --sig KILL 60 git push origin agent/x', 'agent/x', false],
  ['git commit -m "$(cat <<\'EOF\'\nDon\'t (merge\nEOF\n)" && git push origin main', 'agent/x', true], ["git commit -F - <<EOF\nit's\nEOF\ngit push origin main", 'agent/x', true], ["cat <<-E\n\tx'\n\tE\ngit push origin main", 'agent/x', true],
  // Hostile quoting
  ['"git" "push" origin main', 'agent/x', true], ["g''it pu''sh origin ma''in", 'agent/x', true], ['git pu\\sh origin m\\ain', 'agent/x', true], ['git push origin "main"', 'agent/x', true], ["git push origin 'HEAD:main'", 'agent/x', true], ["git push origin $'main'", 'agent/x', true],
  ['git \\\n  push \\\n  origin main', 'agent/x', true], ['git pu\\\nsh origin main', 'agent/x', true], ['git push origin agent/x{,:main}', 'agent/x', true], ['git push origin HEAD@{1}:main', 'agent/x', true],
  ['git push origin "agent/x"', 'main', false], ['git push origin "agent/$SLUG"', 'main', false], ['git push origin $BRANCH', 'main', false], ['git push origin "$(git branch --show-current)"', 'main', false], ['git push "$REMOTE" agent/x', 'main', false],
  ["git commit -m $'it\\'s done' && git push origin main", 'main', true], ["git commit -m $'a\\\\' && git push origin main", 'agent/x', true], ["git commit -m 'it\\' && git push origin main", 'agent/x', true], // $'' takes \' and \\, '' does not
  ["git pu$''sh origin main", 'agent/x', true], ['git pu$""sh origin main', 'agent/x', true],
  // Chains, groups and wrappers
  ['git add . && git commit -m x && git push origin main', 'agent/x', true], ['true || git push origin main', 'agent/x', true], ['echo hi | git push origin main', 'agent/x', true], ['sleep 1 & git push origin main', 'agent/x', true], ['echo a\ngit push origin main', 'agent/x', true],
  ['(git push origin main)', 'agent/x', true], ['{ git push origin main; }', 'agent/x', true], ['if git push origin main; then echo ok; fi', 'agent/x', true], ['for b in x; do git push origin main; done', 'agent/x', true], ['! git push origin main', 'agent/x', true], ['echo $(git push origin main)', 'agent/x', true], ['echo `git push origin main`', 'agent/x', true], ['echo "$(git push origin main)"', 'agent/x', true],
  ['a[0]=x git push origin main', 'agent/x', true], ['a[0]+=x git push origin main', 'agent/x', true], ['a[0]=x git push origin agent/x', 'agent/x', false],
  ['coproc git push origin main', 'agent/x', true], ['coproc git push origin agent/x', 'agent/x', false],
  ['X=1 Y="a b" git push origin main', 'agent/x', true], ['env git push origin main', 'agent/x', true], ['env -u A X=1 git push origin main', 'agent/x', true], ['command git push origin main', 'agent/x', true], ['/usr/bin/git push origin main', 'agent/x', true], ['"C:\\Program Files\\Git\\cmd\\git.exe" push origin main', 'agent/x', true],
  ['git -c a.b=c push origin main', 'agent/x', true], ['git --git-dir=.git push origin main', 'agent/x', true], ['git --no-pager -C x push origin main', 'agent/x', true],
  // Redirections and option values are no refspec
  ['git push origin agent/x 2>&1 | tail -n 3', 'agent/x', false], ['git push origin agent/x > log.txt', 'agent/x', false], ['git push origin agent/x &> log.txt', 'agent/x', false], ['git push origin agent/x 2>/dev/null', 'agent/x', false], ['git push origin main 2>&1', 'agent/x', true],
  // A redirect with no target word before `;` or `(` leaves nothing to drop: the next command's first word stays.
  ['git status 2>&- ; git push origin main', 'agent/x', true], ['git diff <(git log) ; git push origin main', 'agent/x', true],
  ['git push -o ci.skip origin agent/x', 'agent/x', false], ['git push --push-option=x origin agent/x', 'agent/x', false], ['git push --repo origin agent/y agent/x', 'agent/x', false], ['git push -uo ci.skip origin agent/x', 'agent/x', false], ['git push -o x origin main', 'agent/x', true],
  // Refspec shapes
  ['git push origin :', 'agent/x', true], ['git push origin +main', 'agent/x', true], ['git push origin agent/x main', 'agent/x', true], ['git push origin refs/heads/main', 'agent/x', true], ['git push origin refs/heads/agent/x', 'main', false], ['git push origin agent/*:agent/*', 'main', false], ['git push origin refs/heads/*:refs/heads/*', 'agent/x', true], ['git push origin main:agent/x', 'main', false], ['git push origin agent/x:', 'main', false], ['git push origin tag v1.2', 'main', false], ['git push origin refs/notes/x', 'main', false],
  ['git push origin -- main', 'agent/x', true], ['git push --del origin main', 'agent/x', true], ['git push --mir', 'agent/x', true], ['git push -fd origin main', 'agent/x', true], ['git push origin agent/main:agent/x', 'main', false],
  // Not a push: `push` or `merge` as an argument or another tool
  ['git stash push -m x', 'main', false], ['git log --merges', 'main', false], ['docker push main', 'main', false], ['npm run merge', 'main', false], ['echo git push origin main', 'main', false], ['git commit -m push', 'main', false], ['pushd x', 'main', false],
  // PowerShell: backslash is literal, the backtick escapes, ; chains, &-call
  ['Set-Location C:\\x\\main; git push origin main', 'agent/x', true, P], ['cd C:\\x; git.exe push origin main', 'agent/x', true, P], ['git.exe push origin main', 'agent/x', true, P], ['GIT.EXE push origin main', 'agent/x', true, P], ['& "C:\\Program Files\\Git\\cmd\\git.exe" push origin main', 'agent/x', true, P], ['& git push origin main', 'agent/x', true, P],
  ['Set-Location -Path C:\\x; git push origin agent/x', 'agent/x', false, P], ['git push origin agent/x; if ($?) { git push origin main }', 'agent/x', true, P], ['if ($?) { git push origin main}', 'agent/x', true, P], ['try { git push origin main } catch {}', 'agent/x', true, P], ['$out = git push origin main 2>&1', 'agent/x', true, P], ['git push origin agent/x *>&1', 'agent/x', false, P], ['git push origin agent/x 2>$null', 'agent/x', false, P],
  ['git push origin ma`in', 'agent/x', true, P], ["git push origin ma'in'", 'agent/x', true, P], ['git pu`sh origin main', 'agent/x', true, P], ['git `\n push `\n origin main', 'agent/x', true, P], ['git push origin \u201Cmain\u201D', 'agent/x', true, P], ['git --% push origin main', 'agent/x', true, P], ['git push origin $env:BRANCH', 'main', false, P], ['git push origin "agent/$slug"', 'main', false, P],
  ['git commit -m "git push origin main"', 'main', false, P], ["git commit -m 'it''s git push origin main'", 'main', false, P], ['git commit -m "a`"; git push origin main"', 'main', false, P], ["git commit -m @'\nDon't git push origin main\n'@", 'main', false, P], ["git commit -m @'\nDon't\n'@; git push origin main", 'agent/x', true, P], ['git commit -m @"\nDon\'t\n"@; git push origin main', 'agent/x', true, P],
  ['git merge --abort; git push origin agent/x', 'main', false, P], ['gh pr merge 12', 'agent/x', true, P],
  ['$out=git push origin main', 'agent/x', true, P], ['$out= git push origin main', 'agent/x', true, P], ['$out =git push origin main', 'agent/x', true, P], ['$env:X=git push origin main', 'agent/x', true, P], ['$out=git push origin agent/x', 'agent/x', false, P], ['$out=git status', 'main', false, P], ['$a=1; git push origin agent/x --force=$b', 'agent/x', false, P],
];
// Beside an unreadable expansion the base reading is judged too (ruling 3, T-1055): an escaped ${...} in a backtick body, and a word spliced with an
// empty substitution. `mentions` misses the splice, so the plugin hook never starts the script for those; a script wired by hand reads them.
/** @type {Case[]} */
export const BASE_READING_CASES = [
  ["echo `echo \\${x:-\\\\a #}`; git push origin main", 'agent/x', true], ["echo `echo \\${x:-$(true) #}`; git push origin main", 'agent/x', true],
  ["echo `echo \\${x:-\\\" #}`; git push origin main", 'agent/x', true], ["echo `echo \\${x:-\\}} \\\\'; git push origin main; echo \\\\'`", 'agent/x', true],
  ['echo ${x:-$(date)}; git pu$()sh origin main', 'main', true], ['echo ${x:-$(date)}; git pu`true`sh origin main', 'main', true],
  ['echo "${x:-"a"}"; git mer$()ge main', 'main', true], ['echo ${x:-$(date)}; gh pr mer$()ge 5', 'main', true],
];

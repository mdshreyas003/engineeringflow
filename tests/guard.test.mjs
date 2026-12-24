// node --test tests/
// What the guard stops and what it lets through. Each row is a command as the agent would run it.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classify } from '../hooks/guard.mjs';

const ADO = 'node "C:/Users/me/.claude/plugins/engineeringflow/tools/ado/ado.mjs"';
const FLOW = 'node "C:/Users/me/.claude/plugins/engineeringflow/tools/flow/flow.mjs"';
const REST = 'Invoke-RestMethod -Uri https://dev.azure.com/o/p/_apis/git/repositories/r/pullRequests/7';

const cases = {
  pass: [
    ['Bash', 'git status && git commit -m "docs: never use git push --force"'],
    ['Bash', 'git commit -m "$(cat <<\'EOF\'\nExplain git push\n\nDon\'t run ado.mjs pr complete 5\nEOF\n)"'],
    ['Bash', 'git stash push -m wip'],
    ['Bash', 'git push --dry-run origin HEAD'],
    ['Bash', 'grep -rn "bypassPolicy=true" docs'],
    ['Bash', 'cat > notes.md <<EOF\ngit push origin main\ncurl -X POST https://dev.azure.com/o\nEOF'],
    ['Bash', `${ADO} show 5 --md --out ctx.md`],
    ['Bash', `${ADO} show 5 2>&1 | head`],
    ['Bash', `${ADO} pr threads 7`],
    ['Bash', `${ADO} pr --help`],
    ['Bash', `${ADO} pr complete 7 --merge squash --dry-run`],
    ['Bash', `${ADO} pr reply 7 3 --text "will pr complete tomorrow" --dry-run`],
    ['PowerShell', '$ado = "C:\\x\\ado.mjs"; node $ado mine --top 5'],
    ['PowerShell', `${REST} -Method Get`],
    ['Bash', 'curl -s https://dev.azure.com/o/p/_apis/projects'],
    ['Bash', 'az repos pr show --id 7 --query status'],
    ['Bash', 'az boards work-item show --id 5'],
    ['Bash', 'dotnet build App.sln; rm -f tmp.txt'],
    ['Bash', 'curl -X POST http://localhost:5000/api/items -d "{}"'],
    ['Bash', "# what's in the ticket\n" + ADO + ' show 5 --md'],
    ['Bash', 'npm test  # run before git push'],
    ['Bash', 'grep -c "git push" README.md'],
    ['Bash', 'git show HEAD@{1} --stat'],
    ['Bash', "cat > scripts/release.sh <<'EOF'\n#!/bin/bash\ngit push origin main\nEOF"],
    ['Bash', ADO + " comment 5 --file - --dry-run <<'EOF'\nWe don't git push yet.\nEOF"],
    ['PowerShell', ADO + ' comment 5 --text (Get-Content c.md -Raw) --dry-run'],
    ['PowerShell', "git commit -m @'\nDon't git push\n'@"],
    ['Bash', 'git add tools/ado/ado.mjs tests/ado.test.mjs'],
    ['Bash', 'curl -s https://dev.azure.com/o/p/_apis/projects | cut -d\'"\' -f4 | tr -d "\\r"'],
    ['Bash', '[ -d out ] || mkdir out; curl -s https://dev.azure.com/o/p/_apis/projects -o out/p.json'],
    ['Bash', 'git clone https://dev.azure.com/o/p/_git/r && cd r && curl -X POST http://localhost:5000/x -d "{}"'],
    ['Bash', 'az pipelines runs artifact download --run-id 5 --artifact-name a --path .'],
    ['Bash', 'id=$(' + ADO + ' show 5 | jq .id); echo $id created'],
    ['Bash', 'read a b <<< "two words"\naz repos pr show --id 5'],
    ['Bash', 'git push --help'],
    ['Bash', 'echo Now run git push yourself'],
    ['Bash', 'bash commit.sh "docs: explain git push"'],
    ['Bash', "cat > n.md <<'END'\nEND of story, it's over: git push\nEND"],
    ['PowerShell', '$p = @{ Uri = "https://dev.azure.com/o/_apis/x"; Method = "Get" }; Invoke-RestMethod @p'],
    ['Bash', 'curl -X POST https://dev.azure.com/o/p/_apis/wit/wiql -d @q.json'],
    ['Bash', `${FLOW} status 5`],
    ['Bash', `${FLOW} stage 5 build && ${FLOW} ticket 5 T1 --state doing`],
    ['Bash', `${FLOW} publish 5 --push --preview`],
    ['Bash', `${FLOW} write 5 agreement --because "we publish and git push later" <<'EOF'\n- B-1: git push, publish and merge\nEOF`],
    ['Bash', 'gh pr view 5 && gh pr checks 5 && gh issue list'],
    ['Bash', 'gh api repos/o/r/pulls/5/comments'],
    ['Bash', 'gh pr create --help'],
    ['Bash', 'git add tools/flow/flow.mjs && git commit -m "publish"'],
    ['Bash', `flow() { ${FLOW} "$@"; }; flow status; flow ticket 5 T1 --state doing`],
    ['PowerShell', 'Start-Process notepad README.md'],
  ],
  ask: [
    // git push, however it is written
    ['Bash', 'git push'],
    ['Bash', 'git push -u origin HEAD'],
    ['Bash', 'git -C "D:/repo/wt" push origin x'],
    ['Bash', 'cd wt && git -c http.proxy= push'],
    ['PowerShell', '& "C:\\Program Files\\Git\\cmd\\git.exe" push origin x'],
    ['Bash', 'bash -c "git push origin x"'],
    ['Bash', 'pwsh -NoProfile -Command "git push origin x"'],
    ['Bash', 'echo "$(git push origin x)"'],
    ['Bash', 'if git diff --quiet; then git push; fi'],
    ['Bash', 'bash <<EOF\ngit push origin main\nEOF'],
    ['Bash', 'cat <<EOF | bash\ngit push origin main\nEOF'],
    ['Bash', 'git push \\\n  origin main'],
    ['PowerShell', 'git push `\r\n  origin main'],
    ['Bash', 'git commit -m "it\'s done" && git push'],
    ['Bash', 'git push origin "unclosed'],
    ['Bash', "# don't push before tests\nnpm test\ngit push\n# it's done"],
    ['PowerShell', "# Don't forget tests\r\ndotnet test\r\ngit push origin HEAD\r\n# It's up"],
    ['Bash', 'out="$(git -C "D:/my repo" push origin x 2>&1)"'],
    ['Bash', 'git -C $(git rev-parse --show-toplevel) push origin HEAD'],
    ['PowerShell', 'git -C (Get-Location) push origin HEAD'],
    ['Bash', 'git -C ${REPO:-.} push'],
    ['Bash', '(cd wt && git push)'],
    ['PowerShell', 'cmd /c "cd /d D:\\repo && git push"'],
    ['Bash', 'powershell "git push origin main"'],
    ['PowerShell', '$git = "C:\\Program Files\\Git\\cmd\\git.exe"\n& $git push origin main'],
    ['Bash', 'GIT="git -C /d/repo"; $GIT push origin x'],
    ['PowerShell', 'Get-ChildItem | ForEach-Object { git -C $_ push }'],
    ['Bash', 'cat <<< "foo"\ngit push'],
    ['Bash', 'x=$((1 << 4))\ngit push origin main'],
    ['Bash', 'git push>push.log'],
    ['PowerShell', '$out=git push origin main'],
    ['Bash', "echo 'git push origin x' | bash"],
    ['Bash', 'bash -s -- main <<EOF\ngit push origin $1\nEOF'],
    ['PowerShell', '$git = (Get-Command git).Source; & $git push'],
    ['PowerShell', '$a = @("push", "origin", "main"); git @a'],
    ['PowerShell', "Start-Process git -ArgumentList 'push origin main' -NoNewWindow -Wait"],
    ['Bash', 'python -c "import subprocess; subprocess.run([\'git\', \'push\'])"'],
    // ado.mjs
    ['Bash', `${ADO} create --type Task --title "x"`],
    ['Bash', `${ADO} update 5 --state Done`],
    ['Bash', `${ADO} comment 5 --text=--dry-run`],
    ['Bash', `${ADO} pr create --source x --title y`],
    ['Bash', `${ADO} pr --repo R complete 7 --merge squash`],
    ['Bash', `${ADO} pr vote --repo R 7 10`],
    ['Bash', `ADO='${ADO}'; $ADO pr complete 7 --merge squash`],
    ['Bash', `ADO="node /x/ado.mjs"\n\${ADO} pr vote 7 10`],
    ['Bash', `id=$(${ADO} create --type Task --title x)`],
    ['Bash', `ado() { ${ADO} "$@"; }; ado pr complete 7 --merge squash`],
    ['Bash', ADO + ' pr complete 7 --$OPTION squash'],
    ['Bash', 'id="$(' + ADO + ' create --type Task --title "Add login")"'],
    ['Bash', 'url="$(' + ADO + ' pr create --source wi/5-x --title "Add login #5" --description-file d.md)"'],
    ['Bash', "# don't close yet\n" + ADO + " update 5 --state Done\n# it's claimed"],
    ['PowerShell', ADO + ' comment 5 --text (Get-Content c.md -Raw)'],
    ['Bash', ADO + ' comment 5 --text `cat c.md`'],
    ['PowerShell', '$cli = (Get-ChildItem ~/.claude -Recurse -Filter ado.mjs).FullName; node $cli update 5 --state Done'],
    ['Bash', 'ADO=(node "C:/x/ado.mjs"); "${ADO[@]}" update 5 --state Done'],
    ['Bash', 'cat ids | xargs -n1 ' + ADO + ' update --state Done'],
    ['Bash', `${ADO} show 5 && ${ADO} update 5 --state Done`],
    ['PowerShell', '$ado = "C:\\x\\ado.mjs"; node $ado pr reply 7 3 --text "done"'],
    ['PowerShell', '$ado="C:\\x\\ado.mjs"\r\nnode $ado update 5 --add-tag spec'],
    ['Bash', "ADO='" + ADO + "'; for id in 5 6; do $ADO update $id --state Done; done"],
    ['Bash', 'ADO_PROJECT=Foo ' + ADO + ' update 5 --state Done'],
    ['PowerShell', '$r=' + ADO + ' update 5 --state Done'],
    ['Bash', 'node --env-file .env C:/x/ado.mjs update 5 --state Done'],
    // flow.mjs
    ['Bash', `${FLOW} publish`],
    ['Bash', `${FLOW} publish 5 --push`],
    ['Bash', `${FLOW} merge 5 --strategy squash`],
    ['Bash', `FLOW='${FLOW}'; cd .. && $FLOW status && $FLOW publish 2>&1 | tail -5`],
    ['PowerShell', '& $node "C:/x/tools/flow/flow.mjs" publish --push'],
    ['PowerShell', "Start-Process node -ArgumentList 'C:/x/ado.mjs','update','5','--state','Done' -Wait"],
    ['PowerShell', '$node = "C:\\Program Files\\nodejs\\node.exe"; & $node "C:/x/ado.mjs" update 5 --state Done'],
    ['Bash', '"$NODE" /x/flow.mjs publish 5'],
    ['Bash', 'bun /x/flow.mjs publish 5'],
    ['PowerShell', "Start-Process git -WorkingDirectory 'D:/r' -ArgumentList 'push -u origin HEAD' -Wait"],
    ['PowerShell', "Start-Process git -NoNewWindow -RedirectStandardError e.txt -ArgumentList 'push origin x'"],
    ['Bash', `${FLOW} publish 5 > out.txt 2>&1`],
    ['PowerShell', `${FLOW} publish 5 *>&1`],
    ['Bash', `MSYS_NO_PATHCONV=1 ${FLOW} publish 5`],
    ['PowerShell', `$out = & ${FLOW} publish 5 --push 2>&1; $out; exit $LASTEXITCODE`],
    ['PowerShell', `${FLOW} publish 5 | Tee-Object -FilePath out.txt`],
    ['Bash', `set -o pipefail; cd .. && pwd && ${FLOW} publish 5 2>&1 | sed -n 1,40p || exit 1`],
    ['PowerShell', `$x = 'a'; $env:Y = "1"; ${FLOW} publish 5 | Out-String`],
    ['PowerShell', `$out = ${FLOW} publish 5`],
    ['PowerShell', '$flow = "C:\\x\\flow.mjs"; node $flow publish 5'],
    ['Bash', `${FLOW} publish 5 > out.txt 2>&1`],
    // gh
    ['Bash', 'gh pr create --title x --body y'],
    ['Bash', 'gh pr merge 5 --squash'],
    ['Bash', 'gh issue comment 5 --body x'],
    ['Bash', 'gh api repos/o/r/issues -f title=x'],
    ['Bash', 'gh api -X DELETE repos/o/r/issues/5'],
    // az
    ['Bash', 'az repos pr create --title x'],
    ['PowerShell', '$pr=az repos pr create --title x'],
    ['Bash', 'id="$(az repos pr create --title "Add login page" --query pullRequestId -o tsv)"'],
    ['PowerShell', '$az="C:\\x\\az.cmd"; & $az repos pr create --title x'],
    ['Bash', 'az rest -m patch -u https://dev.azure.com/o/p/_apis/git/repositories/r/pullRequests/7 -b @b.json'],
    ['Bash', 'az repos pr update --id 7 --status completed'],
    ['Bash', 'az repos pr update --id 7 --auto-complete true'],
    ['Bash', 'az repos pr set-vote --id 7 --vote approve'],
    ['Bash', 'az boards work-item update --id 5 --state Done'],
    ['Bash', 'az devops invoke --area git --resource pullRequests --http-method PATCH'],
    // REST
    ['PowerShell', `${REST} -Method Patch -Body (@{status="completed"} | ConvertTo-Json)`],
    ['PowerShell', `$u = "https://dev.azure.com/o/_apis/x"; irm $u -Method Post -Body $b`],
    ['Bash', 'curl -d @body.json https://dev.azure.com/o/p/_apis/wit/workItems/5/comments'],
    ['Bash', 'curl -sX DELETE https://dev.azure.com/o/p/_apis/wit/workitems/5'],
    ['Bash', 'URL="https://dev.azure.com/o/_apis/x"; curl -X PATCH "$URL" -d \'[{"value":{"url":"https://github.com/x"}}]\''],
    ['Bash', 'curl -F"file=@a" https://dev.azure.com/o/p/_apis/x'],
    ['Bash', 'python - "$ID" <<\'EOF\'\nimport requests\nrequests.request("PATCH", "https://dev.azure.com/o/_apis/x")\nEOF'],
    ['PowerShell', "@'\nimport requests\nrequests.patch(\"https://dev.azure.com/o/_apis/x\")\n'@ | python -"],
    ['Bash', 'curl -sXPOST https://dev.azure.com/o/p/_apis/x'],
    ['Bash', 'curl --request=DELETE https://dev.azure.com/o/p/_apis/x'],
    ['PowerShell', '$p = @{ Method = "Patch"; Uri = "https://dev.azure.com/o/_apis/x" }; irm @p'],
    ['Bash', 'node -e "require(\'axios\').post(\'https://dev.azure.com/o/p/_apis/x\', {a:1})"'],
    ['Bash', 'python - <<EOF\nimport urllib.request\nurllib.request.Request("https://dev.azure.com/o/_apis/x", data=b, method="PATCH")\nEOF'],
    ['Bash', 'node -e "fetch(\'https://dev.azure.com/o/_apis/x\', { method: \'PATCH\' })"'],
    ['Bash', 'python - <<EOF\nimport requests\nrequests.post("https://dev.azure.com/o/_apis/x")\nEOF'],
  ],
  deny: [
    ['Bash', 'gh pr merge 5 --squash --admin'],
    // the question would describe an older state
    ['Bash', `FLOW='${FLOW}'; $FLOW ticket T1 --state done && $FLOW publish`],
    ['Bash', `git commit -qm x && ${FLOW} publish 5 --push`],
    ['Bash', `${FLOW} publish 5 && ${FLOW} publish 6`],
    ['Bash', `cd $WT && ${FLOW} publish`],
    ['Bash', `HUSKY=0 git commit -qm x && ${FLOW} publish --push`],
    ['Bash', `ENGINEERINGFLOW_WORKSPACE=/x ${FLOW} publish 5`],
    ['Bash', `export ADO_PROJECT=P; ${FLOW} publish 5`],
    ['PowerShell', `$env:ADO_PROJECT = 'P'; ${FLOW} publish 5`],
    ['Bash', `git commit -qm "Read ADO_PROJECT from env" && ${FLOW} publish 5`],
    ['Bash', `${FLOW} comment 5 --preview < c.md && ${FLOW} publish 5`],
    ['Bash', `ID=5; ${FLOW} publish $ID`],
    ['PowerShell', `$out = git commit -qam "x" 2>&1; ${FLOW} publish --push`],
    ['Bash', `X=1 ${FLOW} ticket 5 T1 --state done && ${FLOW} publish 5`],
    ['Bash', `(cd ..); ${FLOW} publish 5`],
    ['Bash', `for i in 5 6; do ${FLOW} publish $i; done`],
    ['PowerShell', `${REST} -Method Patch -Body (@{status="completed";completionOptions=@{bypassPolicy=$true}} | ConvertTo-Json)`],
    ['Bash', 'curl -X PATCH https://dev.azure.com/o/p/_apis/git/pullRequests/7 -d \'{"completionOptions":{"bypassPolicy":true}}\''],
    ['Bash', 'az repos pr update --id 7 --bypass-policy true --status completed'],
    ['Bash', 'git push && az repos pr update --id 7 --bypass-policy'],
  ],
};

for (const [expected, rows] of Object.entries(cases)) {
  for (const [tool, command] of rows) {
    test(`${expected}: ${command.replaceAll(ADO, 'ado.mjs').replace(/\s+/g, ' ').slice(0, 90)}`, () => {
      assert.equal(classify(command, tool)?.decision ?? 'pass', expected);
    });
  }
}

test('a long command is read quickly', () => {
  for (const part of ['echo "a $(b \'c\')" # d\n', '(((', '<<EOF\nx ', "a 'b' {c} "]) {
    const started = performance.now();
    try { classify(part.repeat(100_000 / part.length)); } catch { /* the hook asks */ }
    assert.ok(performance.now() - started < 2000, part);
  }
});

test('the reason names force-push and remote deletion in every form', () => {
  for (const c of ['--force', '-f', '-uf origin x', '-fu origin x', '--force-with-lease=x', 'origin +main', 'origin +HEAD:refs/heads/main', '--mirror']) {
    assert.match(classify(`git push ${c}`).reason, /force-push/, c);
  }
  for (const c of ['origin --delete wi/1', '-d origin wi/1', 'origin :wi/1', '--prune origin']) {
    assert.match(classify(`git push ${c}`).reason, /deletes a branch/, c);
  }
  assert.match(classify('git push origin fix-delete-form').reason, /pushes commits/);
});

const guard = (input) => spawnSync(process.execPath, [fileURLToPath(new URL('../hooks/guard.mjs', import.meta.url))], { input, encoding: 'utf8' });

test('a folder that is entered after the command does not change what the question describes', () => {
  const asked = [];
  const describe = { cwd: process.cwd(), push: (words, dir) => { asked.push(dir); return 'x'; }, flow: (call, dir) => { asked.push(dir); return 'x'; } };
  classify(`${FLOW} publish 5; cd ..`, 'Bash', describe);
  classify('git push origin x; cd ..', 'Bash', describe);
  classify(`cd .. && ${FLOW} publish 5`, 'Bash', describe);
  assert.deepEqual(asked, [process.cwd(), process.cwd(), join(process.cwd(), '..')]);
  asked.length = 0;
  // Where the folder is not certain, a push gets the general question, and a publish is refused.
  for (const before of ['cd .. | true;', '(cd ..);', 'cd $DIR;', 'cd no-such-folder;']) {
    assert.match(classify(`${before} git push origin x`, 'Bash', describe).reason, /pushes commits to the remote/, before);
    assert.equal(classify(`${before} ${FLOW} publish 5`, 'Bash', describe).decision, 'deny', before);
  }
  assert.match(classify('git -C .. push origin x', 'Bash', describe).reason, /pushes commits to the remote/);
  assert.deepEqual(asked, []);
});

test('one command with several effects gives one question that names them all', () => {
  const r = classify('git push -u origin x && gh pr create --title y');
  assert.match(r.reason, /pushes commits.*Also: .*gh pr create/);
});

test('the hook answers Claude Code in its JSON format', () => {
  const r = guard(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push', description: 'try --dry-run' } }));
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.deepEqual([out.hookEventName, out.permissionDecision], ['PreToolUse', 'ask']);
  assert.match(out.permissionDecisionReason, /^engineeringflow guard: /);
});

test('the hook is silent for local work, and asks when it cannot read the payload', () => {
  assert.equal(guard(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm test' } })).stdout, '');
  assert.equal(JSON.parse(guard('not json').stdout).hookSpecificOutput.permissionDecision, 'ask');
});

test('the hook also runs when the plugin is reached through a link', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  try {
    symlinkSync(fileURLToPath(new URL('..', import.meta.url)), join(dir, 'link'), 'junction');
    const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push' } });
    const r = spawnSync(process.execPath, [join(dir, 'link', 'hooks', 'guard.mjs')], { input, encoding: 'utf8' });
    assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'ask');
  } finally {
    rmSync(join(dir, 'link'), { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

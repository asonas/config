require 'json'
require 'minitest/autorun'
require 'open3'

class BlockHeredocCodeTest < Minitest::Test
  HOOK_TIMEOUT = 5
  SCRIPT = File.expand_path('../home@default/.claude/scripts/block-heredoc-code.pl', __dir__)
  REASON = 'ヘレドクでコードを実行しないでください。Write ツールで scratchpad ディレクトリに' \
           'スクリプトファイルを作り、そのファイルを短いコマンドで実行してください' \
           '（例: python3 <scratchpad>/task.py）。'

  def check(command, deny, label = command)
    stdout, stderr, status = Open3.capture3(SCRIPT, stdin_data: JSON.generate(tool_input: {command: command}))
    assert_equal 0, status.exitstatus, label
    assert_equal '', stderr, label
    expected = {'hookSpecificOutput' => {
      'hookEventName' => 'PreToolUse', 'permissionDecision' => 'deny', 'permissionDecisionReason' => REASON
    }}
    assert_equal deny ? expected : '', deny ? JSON.parse(stdout) : stdout, label
  end

  def test_direct_interpreters_and_wrappers
    ["python3 -", 'python3', 'cd x && python3 -u -', 'ruby', 'node', 'perl',
     'bash', 'bash -s arg', 'bash -euo pipefail', '/usr/bin/env python3 -',
     'FOO=1 python3 -', 'mise exec -- ruby', 'uv run --with x python -',
     'uv run --with x -', '.venv/bin/python -', '"$VENV/bin/python" -',
     'sudo -u user env X=y python3', 'timeout -s TERM 3 python3',
     'bundle exec ruby', 'mairu exec --no-login -- python3',
     'python3 -W ignore -X dev', 'ruby -I lib', 'perl -I lib', 'node --require x',
     'osascript -l JavaScript', 'php -d x=1', 'source /dev/stdin', '. /dev/fd/0',
     'python3 -Werror', 'ruby -Iexample', 'perl -MExample', 'perl -0777',
     'python3 2>&1', 'python3 -- /dev/stdin', 'bash +o posix'].each do |head|
      check("#{head} <<'EOF'\nprint(1)\nEOF\n", true)
    end
    check("zsh <<-EOF\n\techo x\n\tEOF\n", true)
    check("python3 0<<\\EOF\nprint(1)\nEOF\n", true)
    check("python3 <<\"EOF\"\nprint(1)\nEOF\n", true)
  end

  def test_nested_and_connected_commands
    ["x=$(python3 - <<'EOF'\nx\nEOF\n)",
     "for x in a; do python3 <<EOF\nx\nEOF\ndone",
     "cat <<EOF | python3 -\nx\nEOF\n",
     "python3 -c \"$(cat <<'EOF'\nprint(1)\nEOF\n)\"",
     "python3 <(cat <<EOF\nprint(1)\nEOF\n)",
     "eval \"$(cat <<EOF\necho x\nEOF\n)\"",
     "cat <<A; python3 <<B\nx\nA\nx\nB\n",
     "cat > f <<EOF\nx\nEOF\npython3 <<PY\nx\nPY\n",
     "python3 <<PY\nx\nPY\narr=(a b)\nfor x in \"${arr[@]}\"; do $cmd \"$x\" & done\nwait"].each do |cmd|
      check(cmd, true)
    end
    %w[ruby perl node osascript].each do |name|
      check("#{name} -e \"$(cat <<EOF\nx\nEOF\n)\"", true)
    end
    check("bash -c \"$(cat <<EOF\nx\nEOF\n)\"", true)
    check("php -r \"$(cat <<EOF\nx\nEOF\n)\"", true)
  end

  def test_data_and_non_commands
    ['cat', "cat > run.py", 'git commit -F -', 'gh pr create --body-file -',
     'codex exec -', 'python3 script.py', "python3 -c 'print(1)'", 'python3 -m json.tool',
     "ruby -ne 'puts $_'", 'bash -n', 'python3 3', 'psql', 'ssh host bash',
     'python3 --help', 'ruby -c', 'perl -c', 'node --check', 'python3 $script',
     'python3 -Im json.tool', "perl -0777ne 'print'", 'python3 -- script.py',
     '$cmd -', 'mise exec python3', 'source file.sh'].each do |head|
      check("#{head} <<EOF\npython3 - <<'PY'\nEOF\n", false)
    end
    ["python3 3<<EOF\nx\nEOF\n", "echo \"python3 - <<EOF\"\nx\nEOF\n",
     "echo 'python3 - <<EOF'\nx\nEOF\n", "grep -n \"python3 <<'EOF'\" file",
     "# python3 - <<EOF\nx\nEOF\n", "python3 -c 'print(1 << 2)'",
     'echo $((1 << 2))', '((1 << 2))', "python3 - <<< 'print(1)'",
     "while read x; do echo $x; done <<EOF\nx\nEOF\n",
     "cat <<EOF | grep python3\nx\nEOF\n", "cat <<EOF | python3 script.py\nx\nEOF\n",
     "cat <<EOF > f; python3 f\nx\nEOF\n", 'echo hello',
     "git commit -m \"$(cat <<'EOF'\nit's `text` (python3 - <<EOF)\nEOF\n)\"",
     "python3 <<EOF\nx\n", "python3 <<EOF 'unterminated",
     "(echo x) <<EOF\nx\nEOF\n", "{ echo x; } <<EOF\nx\nEOF\n"].each { |cmd| check(cmd, false) }
  end

  def test_failures_allow
    ['', '{<<', '{}', JSON.generate(tool_input: {command: []}),
     JSON.generate(tool_input: {command: ('$(' * 60) + "python3 <<EOF\nx\nEOF\n" + (')' * 60)})].each do |raw|
      stdout, stderr, status = Open3.capture3(SCRIPT, stdin_data: raw)
      assert_equal [0, '', ''], [status.exitstatus, stdout, stderr]
    end
  end

  def test_large_body
    start = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    check("cat <<EOF\n#{'x' * 1_048_576}\nEOF\n", false, 'large body')
    assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - start, :<, HOOK_TIMEOUT
  end

  def test_review_regressions
    ["sed -i '' 's/a/b/' f; python3 -", 'echo "a <(b"; python3 -',
     "echo $'it\\'s'; python3 -", 'sudo -n python3 -', 'env -i python3 -',
     'time -p python3 -'].each { |head| check("#{head} <<EOF\nx\nEOF\n", true) }
    check("git commit -m \"a <( python3 - <<EOF\"\nx\nEOF\n", false)
    check("command -v python3 <<EOF\nx\nEOF\n", false)
    check("python3 $((1 << 2)) <<EOF\nx\nEOF\n", false)
    check("python3 \"\\-\" <<EOF\nx\nEOF\n", false)
    start = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    check(('echo word; ' * 20_000) + "python3 - <<EOF\nx\nEOF\n", true, 'many words')
    assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - start, :<, HOOK_TIMEOUT
  end

  def test_continuations_and_pipeline_newline
    check("python3 \\\n  -u - <<'EOF'\nx\nEOF\n", true)
    check("cd x && \\\npython3 - <<'EOF'\nx\nEOF\n", true)
    check("cat <<'EOF' |\nx\nEOF\npython3 -", true)
    check("python3 -m \"$(cat <<EOF\nmodule\nEOF\n)\"", false)
  end

  def test_registration
    settings = JSON.parse(File.read(File.expand_path('../config/claude/shared.json', __dir__)))
    hook = settings.fetch('hooks').fetch('PreToolUse').first.fetch('hooks')[1]
    assert_equal({'type' => 'command', 'command' => '~/.claude/scripts/block-heredoc-code.pl', 'timeout' => HOOK_TIMEOUT}, hook)
    assert File.executable?(SCRIPT)
  end
end

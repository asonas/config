#!/usr/bin/perl
# PreToolUse(Bash) hook.
#
# Deny heredoc code: agents should write files, and inline scripts can stop
# unattended sessions at permission prompts. Allow cat/git/gh text, script
# input data, and uncertain syntax. Always exit 0: die or missing modules can
# exit with code 2, which would accidentally block the command.
use strict;
use warnings;

my $REASON = 'ヘレドクでコードを実行しないでください。Write ツールで '
    . 'scratchpad ディレクトリにスクリプトファイルを作り、'
    . 'そのファイルを短いコマンドで実行してください'
    . '（例: python3 <scratchpad>/task.py）。';
my $MAX_DEPTH = 50;
# Stands for $x, $(...) or `...` inside the value of a word.
my $EXPANSION = "\x01";
# Short options are walked letter by letter until one owns the suffix.
#   inline: the next text is the program   no_run: stdin is not run as code
#   value: takes a value                   suffix: owns the rest of its word
my %PYTHON = (inline => 'c', no_run => 'm', value => 'WX');
my %RUBY = (inline => 'e', no_run => 'c', value => 'rICE', suffix => 'FKWTxi0');
my %PERL = (inline => 'eE', no_run => 'c', value => 'I', suffix => 'MmiFxCDdV',
    digits => '0l');
my %NODE = (inline => 'ep', no_run => 'c', value => 'rC',
    long_inline => [qw(eval print)], long_no_run => [qw(check)],
    long_value => [qw(require import loader experimental-loader conditions)]);
my %SHELL = (inline => 'c', no_run => 'n', stdin => 's', value => 'oO',
    long_value => [qw(rcfile init-file)]);
my %INTERPRETERS = (
    python => \%PYTHON, python2 => \%PYTHON, python3 => \%PYTHON, pypy3 => \%PYTHON,
    ruby => \%RUBY, perl => \%PERL, node => \%NODE, nodejs => \%NODE,
    bash => \%SHELL, sh => \%SHELL, zsh => \%SHELL, dash => \%SHELL,
    ksh => \%SHELL, fish => \%SHELL,
    osascript => {inline => 'e', value => 'ls'},
    php => {inline => 'r', no_run => 'f', value => 'dc'},
    source => {operand_required => 1}, '.' => {operand_required => 1},
);
my %WRAPPERS = (
    command => {no_run => [qw(-v -V)]}, builtin => {}, exec => {value => ['-a']},
    noglob => {}, nocorrect => {}, nohup => {}, time => {},
    env => {value => [qw(-u --unset)], assignments => 1},
    sudo => {value => [qw(-u -g)], assignments => 1}, nice => {value => ['-n']},
    timeout => {value => [qw(-s -k)], operands => 1},
    uv => {subcommand => 'run', value => [qw(--with --with-requirements
        --with-editable -p --python --project --directory --extra --group
        --env-file --index-url)]},
);
my $text;
my $nested_denial;

sub member {
    my ($value, $list) = @_;
    return scalar grep { $_ eq $value } @{ $list || [] };
}

sub new_command {
    return {words => [], heredocs => [], stdout_redirected => 0, piped => 0};
}

sub skip_balanced {
    my ($open, $close, $count) = @_;
    while ($text =~ /\G(.)/gcs) {
        my $character = $1;
        $count++ if $character eq $open;
        $count-- if $character eq $close;
        return unless $count;
        die 'depth' if $count > $MAX_DEPTH;
    }
    die 'unclosed expansion';
}

sub skip_backticks {
    return if $text =~ /\G(?:\\.|[^`\\])*`/gcs;
    die 'unclosed backticks';
}

sub read_ansi_quoted {
    my $value = '';
    while ($text =~ /\G([^'\\]+|\\.|')/gcs) {
        my $part = $1;
        return $value if $part eq "'";
        $part =~ s/^\\//;
        $value .= $part;
    }
    die 'unclosed ANSI quote';
}

sub read_substitution {
    my ($depth) = @_;
    my @commands = scan_commands($depth + 1, 1);
    for my $i (0 .. $#commands) {
        $nested_denial ||= runs_heredoc($commands[$i], $commands[$i + 1]);
    }
    return prints_heredoc(@commands);
}

sub read_expansion {
    my ($word, $depth) = @_;
    if ($text =~ /\G\$\(\(/gc) {
        skip_balanced('(', ')', 2);
    } elsif ($text =~ /\G(?:\$|[<>])\(/gc) {
        my $printed = read_substitution($depth);
        $word->{from_heredoc} ||= $printed;
    } elsif ($text =~ /\G\$\{/gc) {
        skip_balanced('{', '}', 1);
    } elsif ($text =~ /\G`/gc) {
        skip_backticks();
    } elsif ($text =~ /\G\$(?:\w+|[?\@*#!\$-])/gc) {
        # Keep expansion values unknown.
    } else {
        return 0;
    }
    $word->{value} .= $EXPANSION;
    return 1;
}

sub read_double_quoted {
    my ($word, $depth) = @_;
    while (pos($text) < length($text)) {
        return if $text =~ /\G"/gc;
        if ($text =~ /\G\\([\$`"\\\n])/gc) {
            $word->{value} .= $1 unless $1 eq "\n";
        } elsif (substr($text, pos($text), 1) =~ /[\$`]/
            && read_expansion($word, $depth)) {
            next;
        } elsif ($text =~ /\G([^"\$`\\]+|.)/gcs) {
            $word->{value} .= $1;
        }
    }
    die 'unclosed double quote';
}

sub read_word {
    my ($depth) = @_;
    my $word = {value => '', from_heredoc => 0};
    while (pos($text) < length($text)) {
        if ($text =~ /\G\\(.)/gcs) {
            $word->{value} .= $1 unless $1 eq "\n";
        } elsif ($text =~ /\G\$'/gc) {
            $word->{value} .= read_ansi_quoted();
        } elsif ($text =~ /\G'([^']*)'/gcs) {
            $word->{value} .= $1;
        } elsif ($text =~ /\G"/gc) {
            read_double_quoted($word, $depth);
        } elsif (read_expansion($word, $depth)) {
            next;
        } elsif ($text =~ /\G([^\s;&|()<>\x27"\\\$`]+)/gc) {
            $word->{value} .= $1;
        } else {
            my $character = substr($text, pos($text), 1);
            die 'unclosed quote' if $character eq "'" || $character eq '\\';
            last if $character =~ /[\s;&|()<>]/;
            $word->{value} .= $character;
            pos($text)++;
        }
    }
    return $word;
}

sub read_redirection {
    my ($command, $pending, $depth) = @_;
    return 0 unless $text =~ /\G(\d*)(<<<|<<-?|>>|<>|>&|<&|>\||&>|[<>])(?!\()/gc;
    my ($descriptor, $operator) = ($1, $2);
    $text =~ /\G[ \t]*/gc;
    my $word = read_word($depth);
    if ($operator eq '<<' || $operator eq '<<-') {
        die 'delimiter' if $word->{value} eq '' || index($word->{value}, $EXPANSION) >= 0;
        my $heredoc = {delimiter => $word->{value}, tabs => $operator eq '<<-',
            stdin => $descriptor eq '' || $descriptor eq '0'};
        push @{$command->{heredocs}}, $heredoc;
        push @$pending, $heredoc;
    } elsif ($operator =~ />/ && $operator ne '<<<') {
        $command->{stdout_redirected} = 1 if $descriptor eq '' || $descriptor eq '1';
    }
    return 1;
}

sub skip_heredoc_bodies {
    my ($pending) = @_;
    for my $heredoc (@$pending) {
        while ($text =~ /\G([^\n]*)(?:\n|\z)/gc) {
            my $line = $1;
            $line =~ s/^\t+// if $heredoc->{tabs};
            if ($line eq $heredoc->{delimiter}) {
                $heredoc->{valid} = 1;
                last;
            }
            last if pos($text) == length($text);
        }
    }
    @$pending = ();
}

sub scan_commands {
    my ($depth, $nested) = @_;
    die 'depth' if $depth > $MAX_DEPTH;
    my (@commands, @pending);
    my $command = new_command();
    while (pos($text) < length($text)) {
        next if $text =~ /\G(?:[ \t\r]+|\\\n)/gc;
        next if $text =~ /\G\#[^\n]*/gc;
        if ($text =~ /\G\n/gc) {
            if (@{$command->{words}} || @{$command->{heredocs}}) {
                push @commands, $command;
                $command = new_command();
            }
            skip_heredoc_bodies(\@pending);
            next;
        }
        if ($nested && $text =~ /\G\)/gc) {
            push @commands, $command if @{$command->{words}} || @{$command->{heredocs}};
            return @commands;
        }
        if ($text =~ /\G\(\(/gc) {
            skip_balanced('(', ')', 2);
            next;
        }
        next if read_redirection($command, \@pending, $depth);
        if ($text =~ /\G(\|\||\|&?|&&|;;?|&|[()])/gc) {
            my $separator = $1;
            $command->{piped} = $separator eq '|' || $separator eq '|&';
            if (@{$command->{words}} || @{$command->{heredocs}}) {
                push @commands, $command;
                $command = new_command();
            }
            next;
        }
        my $before = pos($text);
        my $word = read_word($depth);
        die 'no progress' unless pos($text) > $before;
        push @{$command->{words}}, $word;
    }
    die 'unclosed substitution' if $nested;
    push @commands, $command if @{$command->{words}} || @{$command->{heredocs}};
    return @commands;
}

sub strip_prefixes {
    my @words = @_;
    while (@words) {
        my $name = $words[0]{value};
        if ($name =~ /^(?:if|then|elif|else|while|until|do|\{|!)$/ || $name =~ /^\w+=/) {
            shift @words;
            next;
        }
        $name =~ s{.*/}{};
        if ($name eq 'mise' || $name eq 'mairu' || $name eq 'bundle') {
            shift @words;
            return unless @words && $words[0]{value} =~ /^(?:exec|x)$/;
            shift @words;
            if ($name ne 'bundle') {
                shift @words while @words && $words[0]{value} ne '--';
                return unless @words;
                shift @words;
            }
            next;
        }
        my $wrapper = $WRAPPERS{$name};
        last unless $wrapper;
        shift @words;
        if ($wrapper->{subcommand}) {
            return unless @words && shift(@words)->{value} eq $wrapper->{subcommand};
        }
        while (@words) {
            my $option = $words[0]{value};
            if ($wrapper->{assignments} && $option =~ /^\w+=/) {
                shift @words;
                next;
            }
            last unless $option =~ /^-/ && $option ne '-';
            shift @words;
            last if $option eq '--';
            return if member($option, $wrapper->{no_run});
            shift @words if member($option, $wrapper->{value});
        }
        shift @words if $wrapper->{operands};
        unshift @words, {value => 'python'} if $name eq 'uv' && @words
            && $words[0]{value} eq '-';
    }
    return @words;
}

sub interpreter_for {
    my ($name) = @_;
    return \%PYTHON if $name =~ /^python3\.\d+$/;
    return $INTERPRETERS{$name};
}

sub program_source {
    my ($command) = @_;
    my @words = strip_prefixes(@{$command->{words}});
    return 'none' unless @words;
    my $name = shift(@words)->{value};
    $name =~ s{.*/}{};
    my $table = interpreter_for($name);
    return 'none' unless $table;
    my $options = 1;
    while (@words) {
        my $word = shift @words;
        my $value = $word->{value};
        return 'none' if index($value, $EXPANSION) >= 0 && !$word->{from_heredoc};
        if ($options && $value eq '--') {
            $options = 0;
            next;
        }
        if ($options && $value =~ /^--([^=]+)(?:=(.*))?$/s) {
            my ($option, $attached) = ($1, $2);
            return 'none' if member($option,
                [qw(help version), @{$table->{long_no_run} || []}]);
            return ('inline', defined($attached) ? $word : shift @words)
                if member($option, $table->{long_inline});
            shift @words if !defined($attached) && member($option, $table->{long_value});
            next;
        }
        if ($options && $value =~ /^[-+](.+)$/s && $value ne '-') {
            my $flags = $1;
            while (length $flags) {
                my $flag = substr($flags, 0, 1, '');
                return 'none' if $flag eq 'h' || index($table->{no_run} || '', $flag) >= 0;
                return 'stdin' if index($table->{stdin} || '', $flag) >= 0;
                if (index($table->{inline} || '', $flag) >= 0) {
                    my $program = length($flags)
                        ? {value => $flags, from_heredoc => $word->{from_heredoc}}
                        : shift @words;
                    return ('inline', $program);
                }
                if (index($table->{value} || '', $flag) >= 0) {
                    shift @words unless length $flags;
                    last;
                }
                last if index($table->{suffix} || '', $flag) >= 0;
                $flags =~ s/^\d+// if index($table->{digits} || '', $flag) >= 0;
            }
            next;
        }
        return ('stdin', $word) if $value =~ m{^(?:-|/dev/stdin|/dev/fd/0|/proc/self/fd/0)$};
        return ('file', $word);
    }
    return $table->{operand_required} ? 'none' : 'stdin';
}

sub cat_without_files {
    my ($command) = @_;
    my @words = strip_prefixes(@{$command->{words}});
    return 0 unless @words && shift(@words)->{value} eq 'cat';
    return !grep { $_->{value} ne '-' && $_->{value} !~ /^-/ } @words;
}

sub runs_heredoc {
    my ($command, $next) = @_;
    my ($source, $program) = program_source($command);
    return 1 if $program && $program->{from_heredoc};
    my @words = strip_prefixes(@{$command->{words}});
    return 1 if @words && $words[0]{value} eq 'eval'
        && grep { $_->{from_heredoc} } @words;
    return 0 unless grep { $_->{stdin} && $_->{valid} } @{$command->{heredocs}};
    return 1 if $source eq 'stdin';
    return 0 unless $next && $command->{piped} && !$command->{stdout_redirected};
    return 0 unless cat_without_files($command);
    my ($next_source) = program_source($next);
    return $next_source eq 'stdin';
}

sub prints_heredoc {
    my @commands = @_;
    return 0 unless @commands == 1;
    my $command = $commands[0];
    return 0 if $command->{stdout_redirected} || !@{$command->{heredocs}};
    return 0 if grep { !$_->{valid} } @{$command->{heredocs}};
    return cat_without_files($command);
}

sub denies_command {
    ($text) = @_;
    pos($text) = 0;
    $nested_denial = 0;
    my @commands = scan_commands(0, 0);
    for my $i (0 .. $#commands) {
        return 1 if runs_heredoc($commands[$i], $commands[$i + 1]);
    }
    return $nested_denial;
}

sub main {
    local $SIG{__WARN__} = sub {};
    eval {
        local $/;
        my $raw = <STDIN>;
        return unless defined($raw) && index($raw, '<<') >= 0;
        require JSON::PP;
        my $input = JSON::PP::decode_json($raw);
        my $command = $input->{tool_input}{command};
        return unless defined($command) && !ref($command);
        return unless denies_command($command);
        my $reason = JSON::PP::decode_json('"' . $REASON . '"');
        print JSON::PP->new->utf8->encode({hookSpecificOutput => {
            hookEventName => 'PreToolUse', permissionDecision => 'deny',
            permissionDecisionReason => $reason,
        }});
    };
    return;
}

main() unless caller;
1;

#!/usr/bin/perl
# Rendering profile for the pinned pgFormatter engine. Native tokenization,
# keyword casing and parser bookkeeping remain authoritative.
use strict;
use warnings;
use pgFormatter::CLI;
use pgFormatter::Beautify;

die "Allman profile requires pgFormatter 5.5\n" unless $pgFormatter::Beautify::VERSION eq '5.5';
sub body_floor {
    my ($self) = @_;
    for my $frame (reverse @{ $self->{project_allman_stack} || [] }) {
        return length($frame->{indent}) + $self->{spaces} if exists $frame->{indent};
    }
    return 0;
}
sub frame_indent {
    my ($self) = @_;
    my $text = $self->{content};
    $text =~ s/\s+$//;
    my ($indent) = $text =~ /(?:^|\n)([ \t]*)[^\n]*$/;
    my $length = defined($indent) ? length($indent) : 0;
    my $floor = body_floor($self);
    return ' ' x ($length > $floor ? $length : $floor);
}
# RFC 0044 names a column "aggregate" and a table "log". pgFormatter knows AGGREGATE as a
# keyword of CREATE AGGREGATE, and log as a function, so it would change their case and
# layout. Here they are ordinary identifiers.
my $dicts = \&pgFormatter::Beautify::set_dicts;
{
    no warnings 'redefine';
    *pgFormatter::Beautify::set_dicts = sub {
        my ($self) = @_;
        $dicts->(@_);
        my $dict = $self->{dict} or die "pgFormatter has no dictionaries\n";
        for my $list (keys %$dict) {
            if (ref($dict->{$list}) eq 'ARRAY') {
                $dict->{$list} = [ grep { !/^(?:aggregate|log)$/i } @{ $dict->{$list} } ];
            }
            elsif (ref($dict->{$list}) eq 'HASH') {
                delete @{ $dict->{$list} }{ grep { /^(?:aggregate|log)$/i } keys %{ $dict->{$list} } };
            }
        }
    };
}
my $emit = \&pgFormatter::Beautify::_add_token;
my $content = \&pgFormatter::Beautify::content;
my $newline = \&pgFormatter::Beautify::_new_line;
{
    no warnings 'redefine';
    # The stock content accessor collapses consecutive opening parentheses.
    # Preserve the renderer's line gaps while retaining every native restoration.
    *pgFormatter::Beautify::content = sub {
        my ($self, $value) = @_;
        return $content->(@_) if defined $value;
        my $prefix = 'QAALLMANGAP';
        my $original = join('', grep { defined($_) }
            $self->{content}, $self->{query},
            values(%{ $self->{keyword_constant} || {} }),
            values(%{ $self->{dynamic_code} || {} }),
            values(%{ $self->{alias_constant} || {} }),
            @{ $self->{placeholder_values} || [] });
        $prefix .= 'X' while index($original, $prefix) >= 0;
        my @gaps;
        $self->{content} =~ s/\(([ \t\r]*\n[ \t\r\n]*)(?=\()/
            push(@gaps, $1); '(' . $prefix . $#gaps . 'X'/ge;
        $content->($self);
        for my $i (0 .. $#gaps) {
            my $marker = $prefix . $i . 'X';
            $self->{content} =~ s/\Q$marker\E/$gaps[$i]/g;
        }
        return $self->{content};
    };
    *pgFormatter::Beautify::_new_line = sub {
        my ($self) = @_;
        return if $self->{project_compact_depth};
        $newline->(@_);
    };
    *pgFormatter::Beautify::_add_token = sub {
        my ($self, $token, $last) = @_;
        # pgFormatter reads any AGGREGATE inside a CREATE statement as CREATE AGGREGATE, and
        # then stops breaking lines. Only CREATE [OR REPLACE] AGGREGATE is one (RFC 0044).
        if ($token =~ /^aggregate$/i && $self->{_is_in_aggregate}
            && !(defined($last) && $last =~ /^(?:CREATE|REPLACE)$/i)) {
            $self->{_is_in_aggregate} = 0;
            $self->{_has_order_by} = 0;
        }
        my $stack = $self->{project_allman_stack} ||= [];
        my $header = $self->{project_allman_header} || '';
        if ($token =~ /^(--|\/\*)/) { }
        elsif ($token =~ /^CREATE$/i) { $header = 'create'; }
        elsif ($header eq 'create') {
            if ($token =~ /^TABLE$/i) { $header = 'table'; }
            elsif ($token !~ /^(GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED|FOREIGN)$/i) { $header = ''; }
        }
        elsif ($token =~ /^(AS|;)$/i) { $header = ''; }
        $self->{project_allman_header} = $header;
        my $frame = {};
        if ($token eq '(') {
            my @lookahead = grep { $_ !~ /^(--|\/\*)/ && $_ ne '(' } @{ $self->{_tokens} };
            my $next = $lookahead[0] || '';
            my $structural = $next =~ /^(SELECT|WITH|VALUES|INSERT|UPDATE|DELETE)$/i
                || $header eq 'table'
                || (($self->{_is_in_returns_table} || 0) && ($last || '') =~ /^TABLE$/i);
            if ($structural) {
                $frame->{indent} = frame_indent($self);
            } else {
                # Keep short expression/call/key lists compact. A query or comment
                # anywhere inside the group prevents compaction of its parent.
                my ($depth, $length, $compact, $contains_query) = (0, 0, 1, 0);
                for my $part (@{ $self->{_tokens} }) {
                    last if $part eq ')' && !$depth;
                    $depth++ if $part eq '(';
                    $depth-- if $part eq ')';
                    $length += length($part) + 1;
                    $contains_query = 1 if $part =~ /^(SELECT|WITH|VALUES|INSERT|UPDATE|DELETE|JOIN)$/i;
                    if ($length > 80 || $contains_query
                        || $part =~ /^(--|\/\*)/ || $part =~ /[\r\n]/) { $compact = 0; }
                }
                if ($contains_query) {
                    $frame->{indent} = frame_indent($self);
                } elsif ($compact) {
                    $frame->{compact} = 1;
                    $self->{project_compact_depth}++;
                }
            }
            $self->{project_allman_header} = '';
            push @$stack, $frame;
        } elsif ($token eq ')') {
            $frame = pop(@$stack) || {};
        }
        if (exists $frame->{indent}) {
            $self->{content} =~ s/[ \t\r\n]+$//;
            $self->{content} .= "\n" if length $self->{content};
            $self->{content} .= $frame->{indent} . $token;
            $self->{_new_line} = 0;
            $self->_new_line($token, $last) if $token eq '(';
        } else {
            my $start = length($self->{content});
            my $at_line_start = $self->{_new_line};
            my $floor = body_floor($self);
            my $level = $self->{_level};
            if ($at_line_start && $floor > ($level || 0) * $self->{spaces}) {
                $self->{_level} = $floor / $self->{spaces};
            }
            $emit->(@_);
            $self->{_level} = $level;
            if ($at_line_start && $floor) {
                my $added = substr($self->{content}, $start);
                if ($added =~ /^([ \t]*)\S/ && length($1) < $floor) {
                    $added =~ s/^[ \t]*/' ' x $floor/e;
                    substr($self->{content}, $start) = $added;
                }
            }
        }
        $self->{project_compact_depth}-- if $token eq ')' && $frame->{compact};
    };
}
# --batch formats a JSON array of sources in one process, so pgFormatter loads once. Each
# source gets a new beautifier, as one run of the command line does. A failure names the index
# of its source.
if (@ARGV && $ARGV[0] eq '--batch') {
    shift @ARGV;
    require JSON::PP;
    binmode(STDIN, ':raw');
    binmode(STDOUT, ':raw');
    my $json = JSON::PP->new->utf8;
    my $sources = $json->decode(do { local $/; <STDIN> });
    my $cli = pgFormatter::CLI->new();
    $cli->get_command_line_args();
    $cli->{'cfg'}->{'input'} = '-';
    $cli->{'cfg'}->{'output'} ||= '-';
    $cli->validate_args();
    my @outputs;
    for my $index (0 .. $#$sources) {
        $cli->{'query'} = $sources->[$index];
        eval { $cli->beautify(); 1 } or do { print STDERR "input $index: $@"; exit 1; };
        push @outputs, $cli->{'ready'};
    }
    print $json->encode(\@outputs);
    exit 0;
}
pgFormatter::CLI->new()->run();

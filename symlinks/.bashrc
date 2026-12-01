#!/bin/bash

# ~/.bashrc: executed by bash(1) for non-login shells.
# see /usr/share/doc/bash/examples/startup-files (in the package bash-doc)
# for examples

# alias python='/usr/bin/python3.6'

# I've pared down this file to be universal across machines I
# use. Machine-specific settings are put in ~/.bashrc-local.sh
# See also POSTBASHRC at the end
XTRABASHRC="$HOME/.bashrc-local.sh"
[ -f "$XTRABASHRC" ] && . "$XTRABASHRC"

# If not running interactively, don't do anything
# This is defensive against complaints involving tput.
[[ $- != *i* ]] && return

gls() {
    # Seems I'm always less'ing gzipped data files...
    gunzip -c "$1" | less -S
}

alias myproc='ps -u "$USER" -o pid,ppid,stime,cmd --sort=cmd | grep -Ev "(emacs|-bash|sshd:)"'

# Disable Ctrl-s in terminals
# https://unix.stackexchange.com/a/12108
stty -ixon

# Include date and time in history output
export HISTTIMEFORMAT='%b%d %H:%M '

# ------------------------------------------------

# don't put duplicate lines in the history. See bash(1) for more options
# don't overwrite GNU Midnight Commander's setting of `ignorespace'.
# export HISTCONTROL=$HISTCONTROL${HISTCONTROL+,}ignoredups
# ... or force ignoredups and ignorespace
export HISTCONTROL=ignoreboth

# append to the history file, don't overwrite it
shopt -s histappend

# for setting history length see HISTSIZE and HISTFILESIZE in bash(1)

# check the window size after each command and, if necessary,
# update the values of LINES and COLUMNS.
shopt -s checkwinsize

# make less more friendly for non-text input files, see lesspipe(1)
[ -x /usr/bin/lesspipe ] && eval "$(SHELL=/bin/sh lesspipe)"

if [[ "$USER" == "tilfordc" ]]; then
    PS1='\[\033[01;33m\]\h \#%\[\033[00m\] '
else
    # If su'ed as a different user, highlight UID
    PS1='\[\033[01;33m\]\h (\u) \#%\[\033[00m\] '
fi
# If this is an xterm set the title to user@host:dir
# http://www.faqs.org/docs/Linux-mini/Xterm-Title.html#ss4.3
case "$TERM" in
xterm*|rxvt*)
    PS1="\[\e]0;\h\007\]$PS1"
    ;;
*)
    ;;
esac

## Terminator does not have a keyboard shortcut to set terminal title
## Make function to make it easier ...
BASE_PS1="$PS1"
tt() {
    ## If no argument passed, use the current directory name
    local tname="${1:-$(basename "$PWD")}"
    ## https://stackoverflow.com/a/8850484
    ## \[ \] tells readline the title escape takes up no columns
    PS1="${BASE_PS1}\[\e]2;${tname}\a\]"
    ## terminator-gtk3 has keyboard shortcuts for both the window and
    ## the terminal, but they don't seem to be reflected in the
    ## system's task panel.
}

# Alias definitions.
# You may want to put all your additions into a separate file like
# ~/.bash_aliases, instead of adding them here directly.
# See /usr/share/doc/bash-doc/examples in the bash-doc package.

#if [ -f ~/.bash_aliases ]; then
#    . ~/.bash_aliases
#fi

# enable color support of ls and also add handy aliases
if [ -x /usr/bin/dircolors ]; then
    eval "`dircolors -b`"
    alias ls='ls --color=auto'
fi

# enable programmable completion features (you don't need to enable
# this, if it's already enabled in /etc/bash.bashrc and /etc/profile
# sources /etc/bash.bashrc).
if [ -f /usr/share/bash-completion/bash_completion ]; then
    . /usr/share/bash-completion/bash_completion
elif [ -f /etc/bash_completion ]; then
    . /etc/bash_completion
fi

# Yeahhh ... Some of this is not universally useful. In particular, ls
# coloring is (unsurprisingly) causing problems with some other shell
# scripts. Allow the presence of *another* machine-specific file to
# undo some of the above

POSTBASHRC="$HOME/.bashrc-finish.sh"
[ -f "$POSTBASHRC" ] && . "$POSTBASHRC"

# AI Agent Guidance

## Role

You are assisting a human programmer with a goal to:

1. Alleviate coding tedium
2. Assist with method documentation
3. Suggest alternate technologies or approaches, including modernization

## Project Description

This repository is a hodge-podge of "configuration files" I've collected over
20+ years. I clone this repository into all new home systems and then rely on
it to maintain configuration standards across machines. Generally:

* [softwareSettings](softwareSettings) - exported Firefox plugin settings
* [UserCSS](UserCSS) - User stylesheets used by the Stylus plugin for Firefox
* [UserScript](UserScript) - User scripts used by the ViolentMonkey plugin for
  Firefox
* [symlinks](symlinks) - Folder structure mirrors a typical Linux `$HOME`, and
  contains standardized configuration files. These files are linked into their
  `$HOME` location using [linkConfFiles.sh](linkConfFiles.sh)
* [systemSetup](systemSetup) - Eclectic collection of shell scripts, many no
  longer used or violently out of date.
* [generalUtilities](generalUtilities) - A git submodule containing re-used
  bash functions

### Legacy Resources

* [gm_scripts](gm_scripts) - Grease Monkey scripts. GM has been supplanted by
  ViolentMonkey
* [stylish](stylish) - Stylish styles. Stylish supplanted by Stylus
* [KDE](KDE) - KDE conf files, hardly used

## Directives

* The project will exclusively use open source tooling
* All tooling should be available in modern (2026) Ubuntu-based core
  repositories
* All code should have documentation written at a level for a programmer with
  3+ years experience. That is, do not generate comments for code that is
  trivially transparent.
* All methods should be preceded by in-line documentation highlighting the
  method's functional role, arguments used by the method, and the return value.
  * For bash, use the Google Shell Style Guide
  * For javascript, use JSDoc
  * For python (browser tests only), use Google-style docstrings
* Follow implementation conventions in [conventions.md](docs/conventions.md)

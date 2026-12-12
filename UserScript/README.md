# User Scripts

These files are consumed by the Firefox Violentmonkey plugin ([Firefox
Addons][FFAddon], [GitHub][GitHub]), which allows the browser to inject
user-supplied JavaScript on third-party pages.

This is a powerful mechanism to customize pages or add functionality.
Generally, these scripts are used to:

* Reorganize page layout (for example, shuffling or refactoring elements)
* Add new page elements (for example, a frequently-used link appearing at the
  bottom of a page may be replicated at the top)
* Add small utilities to a page (for example, adding a zoom slider for an image
  on the page)

That said, it is always preferable to alter page layout using Stylus, when
possible (user styles are stored in [UserCSS](../UserCSS/)). If a page has a
user script, it almost certainly has a user style as well. A frequent use of
user styles is to hide page components (eg ads not caught by Firefox adblocker
plugins, or social media buttons, which I never use). If these elements can be
cleanly caught with a CSS selector they are dealt with in a user style, but
sometimes code is needed to identify such elements when CSS selectors fail.

Some websites have multiple scripts, either for code organization or because
some scripts are run only on particular pages.

[FFAddon]: https://addons.mozilla.org/en-US/firefox/addon/violentmonkey/
[GitHub]: https://github.com/violentmonkey/violentmonkey

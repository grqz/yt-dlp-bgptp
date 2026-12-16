## Installation

Editable `pip install` is recommended for local development. Run this to install the plugin, its development dependencies, and yt-dlp nightly:
```shell
(pushd plugin && pip install -e . --group dev --pre "yt-dlp[default]" && popd)
```

If you haven't installed the `devDependencies` for the server, install them:
```shell
(pushd server && npm ci && popd)
```

## Coding conventions

Since the provider consists of two parts(the **Provider Server**(coded in TypeScript) and the **Provider Plugin**(coded in Python)), we have different code formatting standards for them.

Please format your code by running this script below before you push a commit:

> [!NOTE]
> Make sure you have `ruff` and `autopep8` (included in the `dev` dependency group of the plugin), and `eslint` and `prettier` (included in the package.json `devDependencies`) installed already

```shell
ruff check --fix plugin/
autopep8 --in-place plugin/

(pushd server && npm run fmt && popd)
```

If you don't want the code formatter to fix your code automatically, you may check if there's any problem with your code with this script:

```shell
ruff check plugin/
autopep8 plugin/

(pushd server && npm run fmtc && popd)
```

### **Provider Server**(TypeScript):

Please make sure your code passes `eslint` and `prettier` checks by running the script above.

### **Provider Plugin**(Python):

We follow the [yt-dlp coding conventions](https://github.com/yt-dlp/yt-dlp/blob/master/CONTRIBUTING.md#yt-dlp-coding-conventions). You can use `ruff` and `autopep8` to format your code, as shown in the script above.

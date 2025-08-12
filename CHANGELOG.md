# Change Log

All notable changes to the "appinterface-vscode-extension" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [0.1.0] - 2025-08-12

### Added
- **$ref Navigation**: Hover and "Go to Definition" support for `$ref` tags that link to data/ files
- **Resource Navigation**: Hover and "Go to Definition" support for `path` fields in resources that link to resources/ files
- **Smart Search**: Context-aware search functionality that categorizes results by directory type
  - Searches across data/, resources/, docs/, and schemas/ directories
  - Groups results by context (Configuration Data, Resource Templates, Documentation, Schema Definitions)
  - Provides clickable search results with file previews and syntax highlighting
  - Smart ranking prioritizes data files over other types
- **Enhanced Hover Tooltips**: Rich hover information showing file paths and clickable links
- **Test Resource Detection**: Distinguishes between regular resources and test resources

### Features
- Navigate from `$ref: /aws/account.yml` to `data/aws/account.yml`
- Navigate from `path: /observability/route.yaml` to `resources/observability/route.yaml`
- Access Smart Search via Command Palette: "AppInterface: Smart Search"
- **Right-click context menu**: Select any text and right-click to search for it directly
- Visual search results with syntax highlighting and file context
- Click any search result to jump directly to the file and line

## [0.0.1] - 2025-07-01

- Initial release with basic YAML schema validation

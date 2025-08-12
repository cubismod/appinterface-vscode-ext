# AppInterface VS Code Extension

This extension provides comprehensive navigation, validation, and search capabilities for [App-Interface](https://github.com/app-sre/app-interface) repositories. It enhances the development experience by understanding the unique structure of app-interface projects.

## Installation

The extension is not published in the VS Code marketplace. To install:

* Build the package with `make package`
* Install it with `code --install-extension appinterface-vscode-extension-0.1.0.vsix`
* The extension automatically activates when working with YAML files in a workspace containing `schemas/metaschema-1.json`

## Features

### 🔗 Smart Navigation

**$ref Links**: Hover over or use "Go to Definition" (F12) on any `$ref` tag to navigate to referenced files:

```yaml
terraformState:
  $ref: /aws/app-sre-stage/state.yml  # ← Click to open data/aws/app-sre-stage/state.yml
```

**Resource Paths**: Navigate to resource templates and tests:

```yaml
- provider: resource-template
  path: /observability/pushgateway.route.yaml  # ← Click to open resources/observability/pushgateway.route.yaml
```

### 🔍 Smart Search

**Context-Aware Search**: Search across the entire app-interface structure with intelligent categorization:

1. **Command Palette**: `Ctrl+Shift+P` → "AppInterface: Smart Search"
2. **Right-Click Menu**: Select any text → Right-click → "AppInterface: Smart Search for Selection"

Search results are organized by context:
* 📁 **Configuration Data** (data/)
* 🔧 **Resource Templates** (resources/)  
* 📚 **Documentation** (docs/)
* 📋 **Schema Definitions** (schemas/)

### ✅ Schema Validation

Automatic validation of YAML files against app-interface schemas with detailed error messages and precise location highlighting.

### 💡 Enhanced Hover Information

Rich hover tooltips showing:
* File paths and clickable navigation links
* Context about whether it's a data file, resource, or test
* Warning messages for missing files

## Requirements

* VS Code 1.95.0 or higher
* App-interface repository structure with `schemas/` directory

## Extension Settings

Currently no configurable settings. The extension automatically detects app-interface repositories and activates on YAML files.

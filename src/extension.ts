// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
import YAML, { Document, YAMLMap } from "yaml";

import {
  Diagnostic,
  DiagnosticSeverity,
  ExtensionContext,
  languages,
  Position,
  Range,
  TextDocument,
  TextDocumentChangeEvent,
  workspace,
  Uri,
  Hover,
  MarkdownString,
  DefinitionProvider,
  Location,
  HoverProvider,
  CancellationToken,
  commands,
  window,
  QuickPickItem,
  QuickPickOptions,
  ViewColumn,
  WebviewPanel,
  Selection,
} from "vscode";

import type { Ajv as AjvType } from "ajv";
import Ajv from "ajv";
const URI = require("uri-js");
const fs = require("fs");

/**
 * Resolves a $ref path to an absolute file system path
 * @param refPath The $ref path like "/aws/app-sre-stage/account.yml"
 * @param workspaceRoot The workspace root path
 * @returns The absolute file path
 */
function resolveRefPath(refPath: string, workspaceRoot: string): string {
  // Remove leading slash and prepend data directory
  const normalizedPath = refPath.startsWith('/') ? refPath.slice(1) : refPath;
  return join(workspaceRoot, 'data', normalizedPath);
}

/**
 * Checks if a file exists at the given path
 * @param filePath The file path to check
 * @returns true if file exists, false otherwise
 */
function fileExists(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolves a resource path to an absolute file system path
 * @param resourcePath The resource path like "/observability/pushgateway.route.yaml"
 * @param workspaceRoot The workspace root path
 * @returns The absolute file path
 */
function resolveResourcePath(resourcePath: string, workspaceRoot: string): string {
  // Remove leading slash and prepend resources directory
  const normalizedPath = resourcePath.startsWith('/') ? resourcePath.slice(1) : resourcePath;
  return join(workspaceRoot, 'resources', normalizedPath);
}

/**
 * Finds $ref values in a YAML document at a specific position
 * @param document The text document
 * @param position The position to check
 * @returns The $ref value if found, null otherwise
 */
function findRefAtPosition(document: TextDocument, position: Position): string | null {
  const line = document.lineAt(position.line);
  const lineText = line.text;
  
  // Look for $ref pattern
  const refMatch = lineText.match(/\$ref:\s*([^\s#]+)/);
  if (refMatch) {
    const refValue = refMatch[1].trim();
    // Check if the position is within the ref value
    const refStart = lineText.indexOf(refValue);
    const refEnd = refStart + refValue.length;
    
    if (position.character >= refStart && position.character <= refEnd) {
      return refValue;
    }
  }
  
  return null;
}

/**
 * Finds resource path values in a YAML document at a specific position
 * @param document The text document
 * @param position The position to check
 * @returns Object with path and type if found, null otherwise
 */
function findResourcePathAtPosition(document: TextDocument, position: Position): {path: string, type: 'resource' | 'test'} | null {
  const line = document.lineAt(position.line);
  const lineText = line.text;
  
  // Look for path pattern in resource definitions
  const pathMatch = lineText.match(/path:\s*([^\s#]+)/);
  if (pathMatch) {
    const pathValue = pathMatch[1].trim();
    // Check if the position is within the path value
    const pathStart = lineText.indexOf(pathValue);
    const pathEnd = pathStart + pathValue.length;
    
    if (position.character >= pathStart && position.character <= pathEnd) {
      // Determine if this is a test path or regular resource path
      const isTestPath = lineText.includes('- /') && 
                        (document.lineAt(Math.max(0, position.line - 1)).text.includes('tests:') ||
                         document.lineAt(Math.max(0, position.line - 2)).text.includes('tests:'));
      
      return { 
        path: pathValue, 
        type: isTestPath ? 'test' : 'resource'
      };
    }
  }
  
  return null;
}

/**
 * Interface for search results
 */
interface SearchResult {
  file: string;
  line: number;
  column: number;
  text: string;
  context: 'data' | 'resources' | 'docs' | 'schemas' | 'other';
  relativePath: string;
  contextLines?: Array<{
    lineNumber: number;
    content: string;
    isMatch: boolean;
  }>;
}

/**
 * Smart Search functionality for app-interface
 */
class SmartSearch {
  constructor(private workspaceRoot: string) {}

  private getFileContext(filePath: string): 'data' | 'resources' | 'docs' | 'schemas' | 'other' {
    const relativePath = filePath.replace(this.workspaceRoot, '').replace(/^[\/\\]/, '');
    
    if (relativePath.startsWith('data/')) return 'data';
    if (relativePath.startsWith('resources/')) return 'resources';
    if (relativePath.startsWith('docs/')) return 'docs';
    if (relativePath.startsWith('schemas/')) return 'schemas';
    return 'other';
  }

  private async searchInDirectory(searchTerm: string, directory: string): Promise<SearchResult[]> {
    const results: SearchResult[] = [];
    
    try {
      const dirPath = join(this.workspaceRoot, directory);
      if (!fs.existsSync(dirPath)) {
        return results;
      }

      await this.searchRecursively(searchTerm, dirPath, results);
    } catch (error) {
      console.error(`Error searching in ${directory}:`, error);
    }

    return results;
  }

  private async searchRecursively(searchTerm: string, dirPath: string, results: SearchResult[]): Promise<void> {
    const entries = readdirSync(dirPath);

    for (const entry of entries) {
      const fullPath = join(dirPath, entry);
      const stat = statSync(fullPath);

      if (stat.isDirectory()) {
        // Skip common directories that shouldn't be searched
        if (!['node_modules', '.git', 'dist', '.vscode'].includes(entry)) {
          await this.searchRecursively(searchTerm, fullPath, results);
        }
      } else if (stat.isFile() && this.shouldSearchFile(entry)) {
        await this.searchInFile(searchTerm, fullPath, results);
      }
    }
  }

  private shouldSearchFile(filename: string): boolean {
    const searchableExtensions = ['.yml', '.yaml', '.md', '.json', '.txt'];
    return searchableExtensions.some(ext => filename.endsWith(ext));
  }

  private async searchInFile(searchTerm: string, filePath: string, results: SearchResult[]): Promise<void> {
    try {
      const content = readFileSync(filePath, 'utf8');
      const lines = content.split('\n');
      const context = this.getFileContext(filePath);
      const relativePath = filePath.replace(this.workspaceRoot, '').replace(/^[\/\\]/, '');

      const regex = new RegExp(searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let match;
        while ((match = regex.exec(line)) !== null) {
          // Get context lines (2 before and 2 after)
          const contextLines = [];
          const startLine = Math.max(0, i - 2);
          const endLine = Math.min(lines.length - 1, i + 2);
          
          for (let j = startLine; j <= endLine; j++) {
            const isMatchLine = j === i;
            const lineNum = j + 1;
            const lineContent = lines[j];
            contextLines.push({
              lineNumber: lineNum,
              content: lineContent,
              isMatch: isMatchLine
            });
          }

          results.push({
            file: filePath,
            line: i + 1,
            column: match.index + 1,
            text: line.trim(),
            context,
            relativePath,
            contextLines
          });
        }
      }
    } catch (error) {
      // Skip files that can't be read
    }
  }

  async search(searchTerm: string): Promise<SearchResult[]> {
    const allResults: SearchResult[] = [];
    
    // Search in parallel across all directories
    const searchPromises = [
      this.searchInDirectory(searchTerm, 'data'),
      this.searchInDirectory(searchTerm, 'resources'),
      this.searchInDirectory(searchTerm, 'docs'),
      this.searchInDirectory(searchTerm, 'schemas')
    ];

    const results = await Promise.all(searchPromises);
    results.forEach(dirResults => allResults.push(...dirResults));

    // Sort results by context priority and then by file path
    const contextPriority = { 'data': 1, 'resources': 2, 'docs': 3, 'schemas': 4, 'other': 5 };
    return allResults.sort((a, b) => {
      const contextDiff = contextPriority[a.context] - contextPriority[b.context];
      if (contextDiff !== 0) return contextDiff;
      return a.relativePath.localeCompare(b.relativePath);
    });
  }
}

/**
 * Hover provider for $ref links and resource paths
 */
class RefHoverProvider implements HoverProvider {
  constructor(private workspaceRoot: string) {}

  provideHover(
    document: TextDocument, 
    position: Position, 
    token: CancellationToken
  ): Hover | null {
    // Check for $ref first
    const refValue = findRefAtPosition(document, position);
    if (refValue) {
      return this.createHoverForRef(document, position, refValue);
    }

    // Check for resource path
    const resourceInfo = findResourcePathAtPosition(document, position);
    if (resourceInfo) {
      return this.createHoverForResourcePath(document, position, resourceInfo);
    }

    return null;
  }

  private createHoverForRef(document: TextDocument, position: Position, refValue: string): Hover {
    const resolvedPath = resolveRefPath(refValue, this.workspaceRoot);
    const markdown = new MarkdownString();
    
    if (fileExists(resolvedPath)) {
      markdown.appendMarkdown(`**$ref:** \`${refValue}\`\n\n`);
      markdown.appendMarkdown(`[View Source](${Uri.file(resolvedPath)})\n\n`);
      markdown.appendMarkdown(`*Path:* \`${resolvedPath}\``);
      markdown.isTrusted = true;
    } else {
      markdown.appendMarkdown(`**$ref:** \`${refValue}\`\n\n`);
      markdown.appendMarkdown(`⚠️ *File not found:* \`${resolvedPath}\``);
    }

    const line = document.lineAt(position.line);
    const lineText = line.text;
    const refStart = lineText.indexOf(refValue);
    const range = new Range(
      new Position(position.line, refStart),
      new Position(position.line, refStart + refValue.length)
    );

    return new Hover(markdown, range);
  }

  private createHoverForResourcePath(document: TextDocument, position: Position, resourceInfo: {path: string, type: 'resource' | 'test'}): Hover {
    const resolvedPath = resolveResourcePath(resourceInfo.path, this.workspaceRoot);
    const markdown = new MarkdownString();
    
    const typeLabel = resourceInfo.type === 'test' ? 'Test Resource' : 'Resource';
    
    if (fileExists(resolvedPath)) {
      markdown.appendMarkdown(`**${typeLabel}:** \`${resourceInfo.path}\`\n\n`);
      markdown.appendMarkdown(`[View Source](${Uri.file(resolvedPath)})\n\n`);
      markdown.appendMarkdown(`*Path:* \`${resolvedPath}\``);
      markdown.isTrusted = true;
    } else {
      markdown.appendMarkdown(`**${typeLabel}:** \`${resourceInfo.path}\`\n\n`);
      markdown.appendMarkdown(`⚠️ *File not found:* \`${resolvedPath}\``);
    }

    const line = document.lineAt(position.line);
    const lineText = line.text;
    const pathStart = lineText.indexOf(resourceInfo.path);
    const range = new Range(
      new Position(position.line, pathStart),
      new Position(position.line, pathStart + resourceInfo.path.length)
    );

    return new Hover(markdown, range);
  }
}

/**
 * Definition provider for $ref links and resource paths (Go to Definition)
 */
class RefDefinitionProvider implements DefinitionProvider {
  constructor(private workspaceRoot: string) {}

  provideDefinition(
    document: TextDocument,
    position: Position,
    token: CancellationToken
  ): Location | null {
    // Check for $ref first
    const refValue = findRefAtPosition(document, position);
    if (refValue) {
      const resolvedPath = resolveRefPath(refValue, this.workspaceRoot);
      if (fileExists(resolvedPath)) {
        return new Location(Uri.file(resolvedPath), new Position(0, 0));
      }
    }

    // Check for resource path
    const resourceInfo = findResourcePathAtPosition(document, position);
    if (resourceInfo) {
      const resolvedPath = resolveResourcePath(resourceInfo.path, this.workspaceRoot);
      if (fileExists(resolvedPath)) {
        return new Location(Uri.file(resolvedPath), new Position(0, 0));
      }
    }

    return null;
  }
}

/**
 * Creates the Smart Search command
 */
async function createSmartSearchCommand(workspaceRoot: string) {
  const searchTerm = await window.showInputBox({
    prompt: 'Enter search term',
    placeHolder: 'e.g., "app-sre-stage", "prometheus", "route"...'
  });

  if (!searchTerm) {
    return;
  }

  await executeSmartSearch(workspaceRoot, searchTerm);
}

/**
 * Creates the Smart Search command for selected text
 */
async function createSmartSearchSelectionCommand(workspaceRoot: string) {
  const editor = window.activeTextEditor;
  if (!editor) {
    return;
  }

  const selection = editor.selection;
  if (selection.isEmpty) {
    // Fallback to regular smart search if no selection
    await createSmartSearchCommand(workspaceRoot);
    return;
  }

  const selectedText = editor.document.getText(selection).trim();
  if (!selectedText) {
    return;
  }

  await executeSmartSearch(workspaceRoot, selectedText);
}

/**
 * Executes the Smart Search with progress indicator
 */
async function executeSmartSearch(workspaceRoot: string, searchTerm: string) {
  window.withProgress({
    location: { viewId: 'workbench.view.explorer' },
    title: `Searching for "${searchTerm}"...`,
    cancellable: false
  }, async () => {
    const smartSearch = new SmartSearch(workspaceRoot);
    const results = await smartSearch.search(searchTerm);
    
    if (results.length === 0) {
      window.showInformationMessage(`No results found for "${searchTerm}"`);
      return;
    }

    await showSearchResults(searchTerm, results);
  });
}

/**
 * Shows search results in a webview with pagination
 */
async function showSearchResults(searchTerm: string, results: SearchResult[]) {
  const RESULTS_PER_PAGE = 50; // Show 50 results per page
  const panel = window.createWebviewPanel(
    'smartSearchResults',
    `Smart Search: ${searchTerm}`,
    ViewColumn.One,
    {
      enableScripts: true,
      retainContextWhenHidden: true
    }
  );

  // Calculate pagination info
  const totalResults = results.length;
  const totalPages = Math.ceil(totalResults / RESULTS_PER_PAGE);
  let currentPage = 1;

  function renderPage(page: number) {
    // Calculate slice indices for current page
    const startIndex = (page - 1) * RESULTS_PER_PAGE;
    const endIndex = startIndex + RESULTS_PER_PAGE;
    const pageResults = results.slice(startIndex, endIndex);

    // Group page results by context
    const grouped = pageResults.reduce((acc, result) => {
      if (!acc[result.context]) {
        acc[result.context] = [];
      }
      acc[result.context].push(result);
      return acc;
    }, {} as Record<string, SearchResult[]>);

  const contextLabels = {
    'data': 'Configuration Data',
    'resources': 'Resource Templates',
    'docs': 'Documentation',
    'schemas': 'Schema Definitions',
    'other': 'Other Files'
  };

  const contextEmojis = {
    'data': '📁',
    'resources': '🔧',
    'docs': '📚',
    'schemas': '📋',
    'other': '📄'
  };

    let htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Smart Search Results</title>
          <style>
              body {
                  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                  margin: 0;
                  padding: 20px;
                  background-color: var(--vscode-editor-background);
                  color: var(--vscode-editor-foreground);
              }
              .search-header {
                  margin-bottom: 20px;
                  padding-bottom: 10px;
                  border-bottom: 1px solid var(--vscode-panel-border);
              }
              .search-term {
                  background-color: var(--vscode-badge-background);
                  color: var(--vscode-badge-foreground);
                  padding: 2px 6px;
                  border-radius: 3px;
                  font-family: monospace;
              }
              .context-section {
                  margin-bottom: 25px;
              }
              .context-header {
                  font-size: 18px;
                  font-weight: bold;
                  margin-bottom: 10px;
                  padding: 8px 0;
                  border-bottom: 1px solid var(--vscode-panel-border);
              }
              .result-item {
                  margin-bottom: 8px;
                  padding: 8px;
                  background-color: var(--vscode-list-hoverBackground);
                  border-radius: 4px;
                  cursor: pointer;
                  transition: background-color 0.2s;
              }
              .result-item:hover {
                  background-color: var(--vscode-list-activeSelectionBackground);
              }
              .result-file {
                  font-family: monospace;
                  font-size: 13px;
                  color: var(--vscode-textLink-foreground);
                  margin-bottom: 2px;
              }
              .result-location {
                  font-size: 11px;
                  color: var(--vscode-descriptionForeground);
                  margin-bottom: 4px;
              }
              .result-text {
                  font-family: monospace;
                  font-size: 12px;
                  background-color: var(--vscode-textCodeBlock-background);
                  padding: 4px 6px;
                  border-radius: 3px;
                  white-space: pre-wrap;
                  overflow-x: auto;
              }
              .highlight {
                  background-color: var(--vscode-editor-findMatchHighlightBackground);
                  color: var(--vscode-editor-findMatchForeground);
                  padding: 1px 2px;
                  border-radius: 2px;
              }
              .stats {
                  color: var(--vscode-descriptionForeground);
                  font-size: 14px;
                  margin-bottom: 15px;
              }
              .context-lines {
                  font-family: monospace;
                  font-size: 12px;
                  background-color: var(--vscode-textCodeBlock-background);
                  border-radius: 3px;
                  overflow-x: auto;
              }
              .context-line-normal, .context-line-match {
                  display: flex;
                  line-height: 1.4;
                  white-space: pre;
              }
              .context-line-match {
                  background-color: var(--vscode-editor-findMatchHighlightBackground);
              }
              .line-number {
                  color: var(--vscode-editorLineNumber-foreground);
                  width: 40px;
                  text-align: right;
                  padding-right: 8px;
                  user-select: none;
                  flex-shrink: 0;
              }
              .line-content {
                  flex: 1;
                  padding-left: 4px;
                  overflow-x: auto;
              }
              .pagination {
                  display: flex;
                  justify-content: center;
                  align-items: center;
                  gap: 10px;
                  margin: 20px 0;
                  padding: 15px 0;
                  border-top: 1px solid var(--vscode-panel-border);
              }
              .pagination-btn {
                  background-color: var(--vscode-button-background);
                  color: var(--vscode-button-foreground);
                  border: none;
                  padding: 6px 12px;
                  border-radius: 3px;
                  cursor: pointer;
                  font-size: 12px;
              }
              .pagination-btn:hover {
                  background-color: var(--vscode-button-hoverBackground);
              }
              .pagination-btn:disabled {
                  background-color: var(--vscode-button-secondaryBackground);
                  color: var(--vscode-button-secondaryForeground);
                  cursor: not-allowed;
              }
              .pagination-info {
                  color: var(--vscode-descriptionForeground);
                  font-size: 12px;
              }
          </style>
      </head>
      <body>
          <div class="search-header">
              <h2>Smart Search Results</h2>
              <p>Search term: <span class="search-term">${searchTerm}</span></p>
              <div class="stats">${totalResults} results found</div>
          </div>
    `;

    // Add pagination controls if needed
    if (totalPages > 1) {
      const startResult = (page - 1) * RESULTS_PER_PAGE + 1;
      const endResult = Math.min(page * RESULTS_PER_PAGE, totalResults);
      
      htmlContent += `
        <div class="pagination">
          <button class="pagination-btn" onclick="changePage(${page - 1})" ${page <= 1 ? 'disabled' : ''}>← Previous</button>
          <span class="pagination-info">Page ${page} of ${totalPages} (showing ${startResult}-${endResult} of ${totalResults})</span>
          <button class="pagination-btn" onclick="changePage(${page + 1})" ${page >= totalPages ? 'disabled' : ''}>Next →</button>
        </div>
      `;
    }

    // Add sections for each context
    for (const [context, contextResults] of Object.entries(grouped)) {
      const emoji = contextEmojis[context as keyof typeof contextEmojis] || '📄';
      const label = contextLabels[context as keyof typeof contextLabels] || context;
      
      htmlContent += `
        <div class="context-section">
          <div class="context-header">${emoji} ${label} (${contextResults.length})</div>
      `;

      for (const result of contextResults) {
        let contextHtml = '';
        
        if (result.contextLines && result.contextLines.length > 0) {
          contextHtml = '<div class="context-lines">';
          for (const contextLine of result.contextLines) {
            const lineClass = contextLine.isMatch ? 'context-line-match' : 'context-line-normal';
            const highlightedContent = contextLine.isMatch 
              ? contextLine.content.replace(
                  new RegExp(`(${searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'),
                  '<span class="highlight">$1</span>'
                )
              : contextLine.content;
              
            contextHtml += `
              <div class="${lineClass}">
                <span class="line-number">${contextLine.lineNumber}</span>
                <span class="line-content">${highlightedContent}</span>
              </div>
            `;
          }
          contextHtml += '</div>';
        } else {
          // Fallback to single line display
          const highlightedText = result.text.replace(
            new RegExp(`(${searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'),
            '<span class="highlight">$1</span>'
          );
          contextHtml = `<div class="result-text">${highlightedText}</div>`;
        }

        htmlContent += `
          <div class="result-item" onclick="openFile('${result.file}', ${result.line}, ${result.column})">
            <div class="result-file">${result.relativePath}</div>
            <div class="result-location">Line ${result.line}, Column ${result.column}</div>
            ${contextHtml}
          </div>
        `;
      }

      htmlContent += '</div>';
    }

    // Add pagination controls at bottom if needed
    if (totalPages > 1) {
      const startResult = (page - 1) * RESULTS_PER_PAGE + 1;
      const endResult = Math.min(page * RESULTS_PER_PAGE, totalResults);
      
      htmlContent += `
        <div class="pagination">
          <button class="pagination-btn" onclick="changePage(${page - 1})" ${page <= 1 ? 'disabled' : ''}>← Previous</button>
          <span class="pagination-info">Page ${page} of ${totalPages} (showing ${startResult}-${endResult} of ${totalResults})</span>
          <button class="pagination-btn" onclick="changePage(${page + 1})" ${page >= totalPages ? 'disabled' : ''}>Next →</button>
        </div>
      `;
    }

    htmlContent += `
          <script>
              const vscode = acquireVsCodeApi();
              
              function openFile(filePath, line, column) {
                  vscode.postMessage({
                      command: 'openFile',
                      filePath: filePath,
                      line: line,
                      column: column
                  });
              }
              
              function changePage(newPage) {
                  if (newPage >= 1 && newPage <= ${totalPages}) {
                      vscode.postMessage({
                          command: 'changePage',
                          page: newPage
                      });
                  }
              }
          </script>
      </body>
      </html>
    `;

    panel.webview.html = htmlContent;
  }

  // Initial render
  renderPage(currentPage);

  // Handle messages from the webview
  panel.webview.onDidReceiveMessage(async (message) => {
    if (message.command === 'openFile') {
      try {
        const document = await workspace.openTextDocument(Uri.file(message.filePath));
        const editor = await window.showTextDocument(document);
        const position = new Position(message.line - 1, message.column - 1);
        editor.selection = new Selection(position, position);
        editor.revealRange(new Range(position, position));
      } catch (error) {
        window.showErrorMessage(`Could not open file: ${message.filePath}`);
      }
    } else if (message.command === 'changePage') {
      currentPage = message.page;
      renderPage(currentPage);
    }
  });
}

function loadMetaSchema(ajv: any, basePath: string, schemaPath: string) {
  try {
    const schemaText = readFileSync(basePath + schemaPath, "utf8");
    const schema = JSON.parse(schemaText);
    const schemaId = schema.$id || schemaPath;
    ajv.addMetaSchema(schema, schemaId);
    console.log(`Loaded meta-schema: ${schemaId}`);
  } catch (e) {
    console.error(`Failed to load meta-schema from ${schemaPath}:`, e);
  }
}

function loadSchemasRecursively(ajv: any, basePath: string, dir: string) {
  const entries = readdirSync(dir);

  for (const entry of entries) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);

    if (stat.isDirectory()) {
      // Recursively load schemas in subfolder
      loadSchemasRecursively(ajv, basePath, fullPath);
    } else if (stat.isFile() && fullPath.endsWith(".yml")) {
      // Load and add the YAML schema
      const schemaText = readFileSync(fullPath, "utf8");
      try {
        const schema = YAML.parseDocument(schemaText) as Document.Parsed;
        const schemaId =
          (schema.contents as YAMLMap).get("$id") ||
          fullPath.slice(basePath.length); // Use $id or fallback to filename as key
        ajv.addSchema(schema.toJSON(), schemaId);
        console.log(`Loaded schema: ${schemaId}`);
      } catch (e) {
        console.error(`Failed to parse schema at ${fullPath}:`, e);
      }
    }
  }
}

function createAjvValidator(schemaDir: string): AjvType {
  const ajv = new Ajv({ strict: false, allErrors: true, verbose: true });
  const addFormats = require("ajv-formats");
  addFormats(ajv);
  // Override "uri" to match jsonschema's RFC 3986 logic
  ajv.addFormat("uri", {
    type: "string",
    validate: (str: string): boolean => {
      const result = URI.parse(str);
      // Consider it valid if it has no "error" and has at least a hostname or path
      return (
        !result.error && (!!result.scheme || !!result.host || !!result.path)
      );
    },
  });
  loadMetaSchema(ajv, schemaDir, "/json-schema-spec-draft-06.json");
  loadMetaSchema(ajv, schemaDir, "/common-1.json");
  loadMetaSchema(ajv, schemaDir, "/metaschema-1.json");
  loadSchemasRecursively(ajv, schemaDir, schemaDir);
  return ajv;
}

function isUserEditInWorkspace(event: TextDocumentChangeEvent): boolean {
  const workspaceFolder = workspace.getWorkspaceFolder(event.document.uri);
  if (workspaceFolder) {
    return true;
  }
  return false;
}

function deduplicateDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  const seen = new Set<string>();
  return diagnostics.filter((d) => {
    const key = `${d.range.start.line}:${d.range.start.character}-${d.range.end.line}:${d.range.end.character}-${d.message}-${d.severity}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function getYamlPathPosition(
  document: TextDocument,
  yamlDoc: Record<string, any>,
  yamlPath: string[],
): Range {
  const defaultRange = new Range(new Position(0, 0), new Position(0, 1));
  let node: any = yamlDoc;
  for (const segment of yamlPath) {
    if (segment === "") {
      continue;
    } // Skip empty segments
    if (!node || typeof node.get !== "function") {
      return defaultRange;
    } // If node is not an object or does not have a get method, return default range
    node = node.get(segment, true); // true = keep node metadata
  }

  if (node?.range && Array.isArray(node.range)) {
    const [startOffset, , endOffset] = node.range;
    const start = document.positionAt(startOffset);
    const end = document.positionAt(endOffset);
    return new Range(start, end);
  }

  return defaultRange; // If node is not found or does not have a range, return default range
}

async function validateAppInterfaceManifest(
  ajv: AjvType,
  textDocument: TextDocument,
): Promise<Diagnostic[]> {
  // In this simple example we get the settings for every validate run.
  //const settings = await getDocumentSettings(textDocument.uri);

  // The validator creates diagnostics for all uppercase words length 2 and more
  const text = textDocument.getText();
  const diagnostics: Diagnostic[] = [];
  let content: Record<string, any> = {};

  try {
    content = YAML.parseDocument(text) as Document.Parsed;
  } catch (e) {
    console.error(`Failed to parse YAML in document ${textDocument.uri}:`, e);
    const diagnostic: Diagnostic = {
      severity: DiagnosticSeverity.Error,
      range: new Range(textDocument.positionAt(0), textDocument.positionAt(1)),
      message: "Invalid YAML document",
      source: "Yaml Parser",
    };
    diagnostics.push(diagnostic);
    return diagnostics;
  }

  let error_msg = "";
  try {
    const valid = ajv.validate(
      content.contents.get("$schema"),
      content.contents.toJSON(),
    );
    if (!valid && ajv.errors) {
      console.log("Validation errors:");
      for (const error of ajv.errors) {
        const error_path = error.instancePath || "/";
        switch (error.keyword) {
          case "additionalProperties":
            error_msg = `Unexpected property '${error.params.additionalProperty}' at ${error_path}`;
            break;
          case "required":
            error_msg = `Missing property '${error.params.missingProperty}' at ${error_path}`;
            break;
          default:
            error_msg = `At ${error_path}: ${error.message}`;
        }
        const diagnostic: Diagnostic = {
          severity: DiagnosticSeverity.Error,
          range: getYamlPathPosition(
            textDocument,
            content,
            error_path.split("/"),
          ),
          message: error_msg,
          source: "AppInterface Schema Validator",
        };
        diagnostics.push(diagnostic);
      }
    }
  } catch (e) {
    (error_msg = `Failed to validate document ${textDocument.uri}:`), e;
    console.error(error_msg);
    const diagnostic: Diagnostic = {
      severity: DiagnosticSeverity.Error,
      range: new Range(textDocument.positionAt(0), textDocument.positionAt(1)),
      message: error_msg,
      source: "AppInterface Schema Validator",
    };
    diagnostics.push(diagnostic);
  }
  return diagnostics;
}

function getAjvValidator(
  validatorsMap: Map<string, AjvType>,
  workspaceFolder: string,
): AjvType {
  if (!validatorsMap.has(workspaceFolder)) {
    console.log(`Creating AJV validator for ${workspaceFolder}`);
    const v = createAjvValidator(workspaceFolder + "/schemas");
    validatorsMap.set(workspaceFolder, v);
  }
  return validatorsMap.get(workspaceFolder)!;
}

// This method is called when your extension is activated
// Your extension is activated the very first time the command is executed
export function activate(context: ExtensionContext) {
  const validatorsMap: Map<string, AjvType> = new Map<string, AjvType>();
  const diagnosticCollection =
    languages.createDiagnosticCollection("appinterface");

  // Get the workspace root path
  const workspaceFolder = workspace.workspaceFolders?.[0];
  if (!workspaceFolder) {
    console.log('No workspace folder found');
    return;
  }
  
  const workspaceRoot = workspaceFolder.uri.fsPath;

  // Register $ref navigation providers
  const hoverProvider = languages.registerHoverProvider(
    { language: 'yaml', scheme: 'file' },
    new RefHoverProvider(workspaceRoot)
  );
  
  const definitionProvider = languages.registerDefinitionProvider(
    { language: 'yaml', scheme: 'file' },
    new RefDefinitionProvider(workspaceRoot)
  );

  // Register Smart Search commands
  const smartSearchCommand = commands.registerCommand('appinterface.smartSearch', () => {
    createSmartSearchCommand(workspaceRoot);
  });
  
  const smartSearchSelectionCommand = commands.registerCommand('appinterface.smartSearchSelection', () => {
    createSmartSearchSelectionCommand(workspaceRoot);
  });

  context.subscriptions.push(hoverProvider, definitionProvider, smartSearchCommand, smartSearchSelectionCommand);

  workspace.onDidChangeTextDocument((event) => {
    if (isUserEditInWorkspace(event) && event.document.languageId === "yaml") {
      const workspaceFolder = workspace
        .getWorkspaceFolder(event.document.uri)
        ?.uri.path.toString();
      const ajv = getAjvValidator(validatorsMap, workspaceFolder || "");
      diagnosticCollection.set(event.document.uri, []);
      console.log("Document changed:", event.document.uri.toString());
      validateAppInterfaceManifest(ajv, event.document)
        .then((diagnostics) => {
          diagnosticCollection.set(
            event.document.uri,
            deduplicateDiagnostics(diagnostics),
          );
          console.log(
            `Diagnostics set for ${event.document.uri.toString()}:`,
            diagnostics,
          );
        })
        .catch((err) => {
          console.error(
            `Error validating document ${event.document.uri.toString()}:`,
            err,
          );
          // Optionally, you can show an error message to the user
          //vscode.window.showErrorMessage(`Error validating document ${event.document.uri.toString()}: ${err.message}`);
        });
    }
  });
}

// This method is called when your extension is deactivated
export function deactivate() {}

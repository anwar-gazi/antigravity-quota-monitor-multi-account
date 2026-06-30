import * as vscode from 'vscode';

/**
 * Singleton logger using a VS Code Output Channel.
 * Accessible from anywhere via Logger.getInstance().
 */
export class Logger {
  private static _instance: Logger | null = null;
  private readonly channel: vscode.OutputChannel;

  private constructor(context: vscode.ExtensionContext) {
    this.channel = vscode.window.createOutputChannel('Antigravity Quota Monitor');
    context.subscriptions.push(this.channel);
  }

  static init(context: vscode.ExtensionContext): void {
    if (!Logger._instance) {
      Logger._instance = new Logger(context);
    }
  }

  static getInstance(): Logger {
    if (!Logger._instance) {
      throw new Error('Logger not initialized. Call Logger.init(context) first.');
    }
    return Logger._instance;
  }

  private write(level: string, message: string) {
    const line = `[${new Date().toLocaleTimeString()}] [${level}] ${message}`;
    this.channel.appendLine(line);
  }

  info(message: string)  { this.write('INFO ', message); }
  warn(message: string)  { this.write('WARN ', message); }
  error(message: string, err?: Error) {
    this.write('ERROR', message + (err ? `: ${err.message}` : ''));
    if (err?.stack) { this.channel.appendLine(err.stack); }
  }

  show() { this.channel.show(); }
}

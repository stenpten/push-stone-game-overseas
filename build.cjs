'use strict';

const fs = require('node:fs');
const path = require('node:path');
const process = require('node:process');

const root = __dirname;
const configPath = path.join(root, 'tsconfig.json');

main().catch((error) => {
  reportFatal(error);
  process.exitCode = 1;
});

async function main() {
  const ts = loadTypeScript();
  const host = formatHost(ts);
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error) failWithDiagnostics(ts, [configFile.error], host, '读取 tsconfig.json 失败');

  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root, undefined, configPath);
  if (parsed.errors.length) failWithDiagnostics(ts, parsed.errors, host, '解析 TypeScript 配置失败');
  if (!parsed.fileNames.length) throw new Error(`TypeScript 配置未匹配到源文件：${configPath}`);

  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const preEmitDiagnostics = ts.getPreEmitDiagnostics(program);
  if (preEmitDiagnostics.length) failWithDiagnostics(ts, preEmitDiagnostics, host, 'TypeScript 类型检查失败');

  const outputs = new Map();
  const emitResult = program.emit(undefined, (fileName, data, writeByteOrderMark) => {
    outputs.set(path.resolve(fileName), writeByteOrderMark ? `\uFEFF${data}` : data);
  });
  if (emitResult.emitSkipped || emitResult.diagnostics.length) {
    failWithDiagnostics(ts, emitResult.diagnostics, host, emitResult.emitSkipped ? 'TypeScript 未生成输出' : 'TypeScript 生成输出失败');
  }

  let written = 0;
  let unchanged = 0;
  for (const [fileName, data] of outputs) {
    let existing;
    try {
      existing = fs.readFileSync(fileName, 'utf8');
    } catch (error) {
      if (!isMissingFile(error)) throw outputError('读取现有构建产物失败', fileName, error);
    }
    if (existing === data) {
      unchanged += 1;
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(fileName), { recursive: true });
      fs.writeFileSync(fileName, data, 'utf8');
      written += 1;
    } catch (error) {
      throw outputError('写入构建产物失败', fileName, error);
    }
  }

  process.stdout.write(`TypeScript build completed (${parsed.fileNames.length} source files; ${written} written, ${unchanged} unchanged).${ts.sys.newLine}`);
}

function loadTypeScript() {
  try {
    return require('typescript');
  } catch (error) {
    const wrapped = new Error('无法加载 TypeScript。请先在项目目录执行 npm install。');
    wrapped.cause = error;
    throw wrapped;
  }
}

function failWithDiagnostics(ts, diagnostics, host, heading) {
  const detail = diagnostics.length
    ? ts.formatDiagnosticsWithColorAndContext(diagnostics, host)
    : '(TypeScript 未提供附加诊断)';
  const error = new Error(`${heading}\n${detail}`);
  error.name = 'BuildError';
  throw error;
}

function formatHost(ts) {
  return {
    getCanonicalFileName: (fileName) => fileName,
    getCurrentDirectory: () => root,
    getNewLine: () => ts.sys.newLine,
  };
}

function isMissingFile(error) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function outputError(heading, fileName, cause) {
  const error = new Error(`${heading}：${fileName}`);
  error.cause = cause;
  return error;
}

function reportFatal(error) {
  if (error instanceof Error) {
    const lines = [`[build] ${error.name}: ${error.message}`];
    if (error.cause instanceof Error) lines.push(`Caused by: ${error.cause.stack ?? error.cause.message}`);
    else if (error.stack && error.name !== 'BuildError') lines.push(error.stack);
    process.stderr.write(`${lines.join('\n')}\n`);
    return;
  }
  process.stderr.write(`[build] Unknown error: ${String(error)}\n`);
}

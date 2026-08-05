import { describe, it, expect } from 'vitest';
import { escapeShellString, buildClaudeCommand } from '../../src/utils/shell.js';

describe('escapeShellString', () => {
  it('should wrap simple strings in single quotes', () => {
    expect(escapeShellString('hello world')).toBe("'hello world'");
  });

  it('should escape single quotes properly', () => {
    expect(escapeShellString("don't")).toBe("'don'\\''t'");
  });

  it('should handle multiple single quotes', () => {
    expect(escapeShellString("can't won't")).toBe("'can'\\''t won'\\''t'");
  });

  it('should handle empty string', () => {
    expect(escapeShellString('')).toBe("''");
  });

  it('should handle string with only single quotes', () => {
    expect(escapeShellString("'''")).toBe("''\\'''\\'''\\'''");
  });
});

describe('buildClaudeCommand', () => {
  // workingDir はDiscordのチャンネル名に由来するため、シェル特殊文字が混入しても
  // 安全なようにクォートしている（未クォートだった旧実装は shell injection の余地があった）。
  it('should build basic command without session ID', () => {
    const command = buildClaudeCommand('/test/dir', 'hello world');
    expect(command).toContain("cd '/test/dir' &&");
    expect(command).toContain("claude --output-format stream-json --model sonnet -p 'hello world' --verbose");
    expect(command).not.toContain('--resume');
  });

  it('should build command with session ID', () => {
    const command = buildClaudeCommand('/test/dir', 'hello world', 'session-123');
    expect(command).toContain("cd '/test/dir' &&");
    expect(command).toContain("--resume 'session-123'");
    expect(command).toContain("-p 'hello world'");
  });

  it('should properly escape prompt with special characters', () => {
    const command = buildClaudeCommand('/test/dir', "don't use this");
    expect(command).toContain("-p 'don'\\''t use this'");
  });

  it('should handle complex prompts', () => {
    const prompt = "Fix the bug in 'config.js' and don't break anything";
    const command = buildClaudeCommand('/project/path', prompt, 'abc-123');
    expect(command).toContain("cd '/project/path' &&");
    expect(command).toContain("--resume 'abc-123'");
    expect(command).toContain("-p 'Fix the bug in '\\''config.js'\\'' and don'\\''t break anything'");
  });

  // sessionIdもworkingDir・promptと同様にクォートする（シェルへ渡す値は一律エスケープ）
  it('should quote a session ID containing shell metacharacters safely', () => {
    const command = buildClaudeCommand('/test/dir', 'hi', 'abc; rm -rf ~');
    expect(command).toContain("--resume 'abc; rm -rf ~'");
    expect(command).not.toMatch(/--resume abc; rm -rf ~/);
  });

  it('should quote a workingDir containing shell metacharacters safely', () => {
    const command = buildClaudeCommand("/tmp/proj; rm -rf ~", 'hi');
    expect(command).toContain("cd '/tmp/proj; rm -rf ~' &&");
    expect(command).not.toMatch(/cd \/tmp\/proj; rm -rf ~/);
  });
});
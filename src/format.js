import os from 'node:os';

/**
 * Replace leading home directory with ~ for compact human display.
 */
export function shortenHome(dirPath, homeDir = os.homedir()) {
  if (!dirPath) return '-';
  if (homeDir && dirPath === homeDir) return '~';
  if (homeDir && dirPath.startsWith(`${homeDir}/`)) {
    return `~${dirPath.slice(homeDir.length)}`;
  }
  return dirPath;
}

/**
 * Truncate string with an ellipsis if it exceeds maxLen.
 */
export function truncate(str, maxLen) {
  if (!str) return '-';
  if (str.length <= maxLen) return str;
  if (maxLen <= 1) return str.slice(0, maxLen);
  return `${str.slice(0, maxLen - 1)}…`;
}

/**
 * Format listening port entries as a clean aligned text table.
 */
export function formatTable(entries, options = {}) {
  const homeDir = options.homeDir ?? os.homedir();
  const maxCmdLen = options.maxCmdLen ?? 52;
  const maxCwdLen = options.maxCwdLen ?? 32;

  if (!entries || entries.length === 0) {
    return 'No listening TCP ports found.';
  }

  const headers = ['PORT', 'PID', 'PROCESS', 'PROJECT', 'CWD', 'USER', 'COMMAND'];
  const rows = entries.map((e) => [
    String(e.port),
    String(e.pid),
    e.process || '-',
    e.project || '-',
    truncate(shortenHome(e.cwd, homeDir), maxCwdLen),
    e.user || '-',
    truncate(e.command || '-', maxCmdLen),
  ]);

  const widths = headers.map((header, i) => {
    let max = header.length;
    for (const row of rows) {
      if (row[i].length > max) max = row[i].length;
    }
    return max;
  });

  const formatRow = (cols) =>
    cols
      .map((col, i) => (i === cols.length - 1 ? col : col.padEnd(widths[i])))
      .join('  ');

  const lines = [
    formatRow(headers),
    widths.map((w) => '-'.repeat(w)).join('  '),
    ...rows.map(formatRow),
  ];

  return lines.join('\n');
}

/**
 * Format arbitrary data as pretty-printed JSON.
 */
export function formatJson(data) {
  return JSON.stringify(data, null, 2);
}

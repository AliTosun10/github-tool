#!/usr/bin/env node

import { select, checkbox, search, confirm, input, Separator } from '@inquirer/prompts';
import chalk from 'chalk';
import { execa } from 'execa';
import fs from 'fs';
import path from 'path';
import boxen from 'boxen';
import { rainbow } from 'gradient-string';
import Table from 'cli-table3';

// ─── Spinner ───────────────────────────────────────────────────────────────

function spinner(text) {
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let i = 0;
  let running = true;
  const timer = setInterval(() => {
    if (running) {
      process.stdout.write(`\r${chalk.cyan(frames[i % frames.length])} ${text}`);
      i++;
    }
  }, 80);

  return {
    stop(msg) {
      running = false;
      clearInterval(timer);
      process.stdout.write(`\r\x1b[K${msg || ''}\n`);
    },
    text(newText) {
      text = newText;
    },
  };
}

// ─── Prompt Theme ──────────────────────────────────────────────────────────

const baseStyle = {
  answer: (text) => chalk.green.bold(text),
  message: (text) => chalk.bold(text),
  error: (text) => chalk.red(text),
  help: (text) => chalk.dim(text),
  highlight: (text) => chalk.cyan.bold(text),
  key: (text) => chalk.cyan(text),
  defaultAnswer: (text) => chalk.dim(text),
};

const selectTheme = {
  prefix: '🔹',
  style: {
    ...baseStyle,
    description: (text) => chalk.dim.italic(text),
    disabled: (text) => chalk.gray.strikethrough(text),
  },
};

const checkboxTheme = {
  prefix: '🔹',
  style: {
    ...baseStyle,
    description: (text) => chalk.dim.italic(text),
    disabled: (text) => chalk.gray.strikethrough(text),
  },
};

const searchTheme = {
  prefix: '🔹',
  style: {
    ...baseStyle,
    description: (text) => chalk.dim.italic(text),
    searchTerm: (text) => chalk.cyan(text),
  },
};

const confirmTheme = {
  prefix: '🔹',
  style: baseStyle,
};

const inputTheme = {
  prefix: '🔹',
  style: baseStyle,
};

// ─── Config ────────────────────────────────────────────────────────────────

const CONFIG_FILE = 'github-tool.config.json';

const defaultConfig = {
  protectedBranches: ['main', 'develop'],
  defaultMergeTarget: 'develop',
  autoPrune: true,
  allowRemoteDelete: false,
  staleDays: 90,
  autoFetch: true,
  confirmForceDelete: true,
  showPRStatus: true,
};

function loadConfig(repoPath = process.cwd()) {
  const configPath = path.join(repoPath, CONFIG_FILE);
  if (fs.existsSync(configPath)) {
    try {
      const file = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      return { ...defaultConfig, ...file };
    } catch {
      console.error(chalk.yellow(`Warning: Could not parse ${CONFIG_FILE}, using defaults.`));
    }
  }
  return { ...defaultConfig };
}

// ─── CLI Args ──────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const flags = new Set();
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      if (arg.includes('=')) {
        const eq = arg.indexOf('=');
        options[arg.slice(0, eq)] = arg.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        options[arg] = argv[++i];
      } else {
        flags.add(arg);
      }
    }
  }
  return { flags, options };
}

// ─── Git Helpers ───────────────────────────────────────────────────────────

async function git(cmdArgs, opts = {}, cwd = process.cwd()) {
  try {
    if (opts.dryRun) {
      console.log(chalk.gray(`[dry-run] git ${cmdArgs.join(' ')}`));
      return '';
    }
    const { stdout } = await execa('git', cmdArgs, { cwd });
    return stdout;
  } catch (err) {
    if (opts.allowFail) return null;
    if (opts.dryRun) return '';
    console.error(chalk.red('Git error:'), err.stderr || err.message);
    if (!opts.noExit) process.exit(1);
    return null;
  }
}

async function autoFetchIfEnabled(config, cwd, dryRun = false) {
  if (config.autoFetch) {
    await git(['fetch', '--prune'], { allowFail: true, dryRun }, cwd);
  }
}

async function getCurrentBranch(cwd) {
  return (await git(['rev-parse', '--abbrev-ref', 'HEAD'], {}, cwd)).trim();
}

async function getBranches(config, cwd, pattern = null) {
  const output = await git(['branch', '--format', '%(refname:short)'], {}, cwd);
  const mergedOutput = await git(
    ['branch', '--merged', config.defaultMergeTarget],
    { allowFail: true },
    cwd,
  );

  const mergedSet = new Set();
  if (mergedOutput) {
    for (const line of mergedOutput.split('\n')) {
      const name = line.replace(/^[*\s]+/, '').trim();
      if (name) mergedSet.add(name);
    }
  }

  const worktreeBranches = new Set(await getWorktreeBranches(cwd));

  const remoteOutput = await git(['branch', '-r'], { allowFail: true }, cwd);
  const remoteSet = new Set();
  if (remoteOutput) {
    for (const line of remoteOutput.split('\n')) {
      const name = line.replace(/^[*\s]+/, '').trim();
      if (name) {
        const localName = name.replace(/^origin\//, '');
        if (localName && localName !== 'HEAD') remoteSet.add(localName);
      }
    }
  }

  let branchNames = output.split('\n').map(s => s.trim()).filter(Boolean);

  if (pattern) {
    const lower = pattern.toLowerCase();
    branchNames = branchNames.filter(b => b.toLowerCase().includes(lower));
  }

  const current = await getCurrentBranch(cwd);

  const branches = [];
  for (const name of branchNames) {
    const timestamp = await getLastCommitDate(name, cwd);
    const prInfo = config.showPRStatus ? await checkPR(name, cwd) : null;

    branches.push({
      name,
      merged: mergedSet.has(name),
      protected: config.protectedBranches.includes(name),
      isCurrent: name === current,
      isWorktreeBranch: worktreeBranches.has(name),
      lastCommitDate: timestamp,
      stale: timestamp ? isStale(timestamp, config) : false,
      prInfo,
      remoteExists: remoteSet.size > 0 ? remoteSet.has(name) : true,
    });
  }

  return branches;
}

async function getWorktreeBranches(cwd) {
  const output = await git(['worktree', 'list', '--porcelain'], { allowFail: true }, cwd);
  if (!output) return [];

  const branches = [];
  const entries = output.split('\n\n');
  for (const entry of entries) {
    const branchLine = entry.split('\n').find(l => l.startsWith('branch '));
    if (branchLine) {
      const ref = branchLine.slice('branch '.length).trim();
      const name = ref.replace('refs/heads/', '');
      if (name) branches.push(name);
    }
  }
  return branches;
}

async function getWorktrees(cwd) {
  const output = await git(['worktree', 'list', '--porcelain'], { allowFail: true }, cwd);
  if (!output) return [];

  const entries = output.split('\n\n').filter(Boolean);
  const results = [];

  for (const entry of entries) {
    const lines = entry.split('\n');
    const wtPath = lines.find(l => l.startsWith('worktree '))?.slice('worktree '.length).trim();
    const head = lines.find(l => l.startsWith('HEAD '))?.slice('HEAD '.length).trim();
    const branchLine = lines.find(l => l.startsWith('branch '));
    const detached = lines.some(l => l === 'detached');

    const branch = branchLine
      ? branchLine.slice('branch '.length).trim().replace('refs/heads/', '')
      : detached
        ? '(detached)'
        : '(unknown)';

    if (wtPath) {
      results.push({ path: wtPath, head, branch, detached, isMain: wtPath === cwd });
    }
  }

  return results;
}

async function getLastCommitDate(branch, cwd) {
  const output = await git(
    ['log', '-1', '--format=%ct', branch],
    { allowFail: true },
    cwd,
  );
  return output && output.trim() ? parseInt(output.trim(), 10) : null;
}

function isStale(timestamp, config) {
  if (!timestamp) return false;
  const days = (Date.now() / 1000 - timestamp) / 86400;
  return days > config.staleDays;
}

// ─── PR Check (native fetch) ───────────────────────────────────────────────

async function checkPR(branch, cwd) {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!token) return null;

  const remote = await git(['remote', 'get-url', 'origin'], { allowFail: true }, cwd);
  if (!remote || !remote.includes('github.com')) return null;

  const match = remote.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
  if (!match) return null;

  const owner = match[1];
  const repo = match[2];

  try {
    const url = `https://api.github.com/repos/${owner}/${repo}/pulls?state=open&head=${encodeURIComponent(owner)}:${encodeURIComponent(branch)}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `token ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ght',
      },
    });

    if (!res.ok) return null;

    const data = await res.json();
    if (Array.isArray(data) && data.length > 0) {
      const pr = data[0];
      return { number: pr.number, url: pr.html_url };
    }
  } catch {
    // network error or invalid JSON – skip PR check
  }

  return null;
}

// ─── Display Helpers ───────────────────────────────────────────────────────

function tagsStr(b) {
  const tags = [];
  if (b.isCurrent) tags.push('current');
  if (b.isWorktreeBranch) tags.push('wt');
  if (b.protected) tags.push('protected');
  if (b.merged) tags.push('merged');
  else tags.push('unmerged');
  if (b.stale) tags.push('stale');
  if (b.prInfo) tags.push(`PR #${b.prInfo.number}`);
  if (!b.remoteExists) tags.push('no-remote');
  return tags.length ? tags.join(', ') : '';
}

function coloredDescription(b) {
  const parts = [];
  if (b.protected) parts.push(chalk.dim('🔒 protected'));
  if (b.isCurrent) parts.push(chalk.blue('⚡ current'));
  if (b.isWorktreeBranch) parts.push(chalk.blue('📂 worktree'));
  if (b.merged) parts.push(chalk.green('✓ merged'));
  else parts.push(chalk.red('⚠ unmerged'));
  if (b.stale) parts.push(chalk.yellow('⏳ stale'));
  if (b.prInfo) parts.push(chalk.cyan(`🔵 PR #${b.prInfo.number}`));
  if (!b.remoteExists) parts.push(chalk.yellow('📴 no remote'));
  return parts.length ? parts.join('  ') : '';
}

function statusIcon(b) {
  if (b.isCurrent) return chalk.bold.blue('▶');
  if (b.protected) return chalk.dim('🔒');
  return chalk.green('✓');
}

function formatBranchLine(b) {
  const icon = statusIcon(b);
  const name = b.isCurrent ? chalk.bold.blue(b.name) : b.name;
  const tag = tagsStr(b);
  return `  ${icon} ${name}${tag ? chalk.dim('  (' + tag + ')') : ''}`;
}

async function displayBranchList(branches, config, compact) {
  const merged = branches.filter(b => b.merged && !b.protected);
  const unmerged = branches.filter(b => !b.merged && !b.protected);
  const protectedList = branches.filter(b => b.protected);

  if (compact) {
    for (const b of branches) {
      if (b.isCurrent) console.log(chalk.blue(`⚡ ${b.name}  (current)`));
      else if (b.protected) console.log(chalk.dim(`🔒 ${b.name}  (protected)`));
      else if (b.merged) console.log(chalk.green(`✓ ${b.name}`));
      else console.log(chalk.red(`⚠ ${b.name}`));
    }
    return;
  }

  console.log(chalk.bold(`\nBranches  (merged target: ${config.defaultMergeTarget})\n`));

  if (protectedList.length) {
    console.log(chalk.dim(`Protected (${protectedList.length})`));
    for (const b of protectedList) console.log(formatBranchLine(b));
    console.log('');
  }

  if (merged.length) {
    console.log(chalk.green(`Merged (${merged.length})`));
    for (const b of merged) console.log(formatBranchLine(b));
    console.log('');
  }

  if (unmerged.length) {
    console.log(chalk.red(`Unmerged (${unmerged.length})`));
    for (const b of unmerged) console.log(formatBranchLine(b));
    console.log('');
  }

  if (!protectedList.length && !merged.length && !unmerged.length) {
    console.log(chalk.dim('No branches found.'));
  }

  console.log(chalk.dim('  Legend:  ') + chalk.green('✓ merged') + chalk.dim('  ') + chalk.red('⚠ unmerged') + chalk.dim('  ') + chalk.dim('🔒 protected') + chalk.dim('  ') + chalk.yellow('⏳ stale') + chalk.dim('  ') + chalk.cyan('🔵 open PR') + '\n');
}

async function displayWorktreeList(cwd, compact) {
  const worktrees = await getWorktrees(cwd);
  if (!worktrees.length) {
    console.log(chalk.yellow('No worktrees found.'));
    return;
  }

  if (compact) {
    for (const wt of worktrees) {
      const active = wt.path === cwd;
      const icon = active ? chalk.blue('⚡') : ' ';
      const branchStr = wt.detached ? chalk.yellow(`[${wt.branch}]`) : chalk.green(`[${wt.branch}]`);
      console.log(`${icon} ${active ? chalk.bold(wt.path) : wt.path}  ${branchStr}`);
    }
    return;
  }

  console.log(chalk.bold('\nWorktrees\n'));
  for (const wt of worktrees) {
    const active = wt.path === cwd;
    const prefix = active ? chalk.bold.blue('▶ ') : '  ';
    const pathStr = active ? chalk.bold(wt.path) : wt.path;
    const branchStr = wt.detached
      ? chalk.yellow(`[${wt.branch}]`)
      : chalk.green(`[${wt.branch}]`);
    const headStr = chalk.dim(wt.head?.slice(0, 8) || '');
    console.log(`${prefix}${pathStr}  ${branchStr}  ${headStr}`);
  }
  console.log('');
  console.log(chalk.dim('  Legend:  ') + chalk.blue('▶ active') + chalk.dim('  ') + chalk.green('[branch]') + chalk.dim('  ') + chalk.yellow('[detached]') + '\n');
}

// ─── Actions ───────────────────────────────────────────────────────────────

async function deleteBranches(branches, cwd, force, dryRun, config) {
  const results = [];
  const current = await getCurrentBranch(cwd);
  const worktreeBranches = new Set(await getWorktreeBranches(cwd));

  for (const b of branches) {
    if (b.protected) {
      results.push({ branch: b.name, status: 'skipped', reason: 'protected' });
      continue;
    }
    if (b.name === current) {
      results.push({ branch: b.name, status: 'skipped', reason: 'current branch' });
      continue;
    }
    if (worktreeBranches.has(b.name)) {
      results.push({ branch: b.name, status: 'skipped', reason: 'checked out in worktree' });
      continue;
    }
    if (!b.merged && !force && b.remoteExists) {
      results.push({ branch: b.name, status: 'skipped', reason: 'not merged (use --force)' });
      continue;
    }

    const flag = (force || !b.merged) ? '-D' : '-d';
    if (dryRun) {
      console.log(chalk.gray(`[dry-run] git branch ${flag} ${b.name}`));
      results.push({ branch: b.name, status: 'would-delete', dryRun: true });
      continue;
    }

    const output = await git(['branch', flag, b.name], { allowFail: true, noExit: true }, cwd);
    if (output === null) {
      results.push({ branch: b.name, status: 'failed' });
    } else {
      results.push({ branch: b.name, status: 'deleted' });
    }

    if (config.allowRemoteDelete) {
      await git(
        ['push', 'origin', '--delete', b.name],
        { allowFail: true, noExit: true, dryRun },
        cwd,
      );
    }
  }

  return results;
}

async function removeWorktrees(worktrees, cwd, dryRun, force = false) {
  const results = [];

  for (const wt of worktrees) {
    if (wt.path === cwd) {
      results.push({ path: wt.path, status: 'skipped', reason: 'current workspace' });
      continue;
    }

    const args = ['worktree', 'remove'];
    if (force) args.push('--force');
    args.push(wt.path);

    if (dryRun) {
      console.log(chalk.gray(`[dry-run] git ${args.join(' ')}`));
      results.push({ path: wt.path, status: 'would-remove', dryRun: true });
      continue;
    }

    const output = await git(args, { allowFail: true, noExit: true }, cwd);
    if (output === null) {
      results.push({ path: wt.path, status: 'failed' });
    } else {
      results.push({ path: wt.path, status: 'removed' });
    }
  }

  return results;
}

// ─── Interactive Flows ─────────────────────────────────────────────────────

async function flowCleanBranches(cwd, config, dryRun, compact) {
  const spin = spinner('Fetching branches…');
  await autoFetchIfEnabled(config, cwd, dryRun);
  const branches = await getBranches(config, cwd);
  spin.stop('');

  const deletable = branches.filter(
    b => !b.protected && !b.isCurrent && !b.isWorktreeBranch,
  );

  if (!deletable.length) {
    console.log(chalk.yellow('No deletable branches found.'));
    return;
  }

  const pattern = await input({
    message: 'Filter pattern (Enter for all):',
    default: '',
    theme: inputTheme,
  });

  const filtered = pattern
    ? deletable.filter(b => b.name.toLowerCase().includes(pattern.toLowerCase()))
    : deletable;

  if (!filtered.length) {
    console.log(chalk.yellow(`No branches matching "${pattern}".`));
    return;
  }

  const choices = [
    new Separator(' Select branches to delete'),
    ...filtered.map(b => ({
      name: b.name,
      value: b.name,
      description: coloredDescription(b),
      checked: b.merged && b.stale,
    })),
  ];

  const selected = await checkbox({
    message: `Select branches to delete (${filtered.length} shown):`,
    choices,
    pageSize: 15,
    theme: checkboxTheme,
    shortcuts: { all: 'a', invert: 'i' },
  });

  if (!selected.length) {
    console.log(chalk.yellow('No branches selected.'));
    return;
  }

  const selectedBranches = filtered.filter(b => selected.includes(b.name));
  const unmergedSelected = selectedBranches.filter(b => !b.merged && b.remoteExists);

  if (unmergedSelected.length && config.confirmForceDelete) {
    const warnLines = unmergedSelected.map(b => `  ${chalk.red('✗')} ${b.name}`).join('\n');
    console.log('\n' + boxen(
      `${chalk.red.bold('⚠ DANGER')}\n\n${warnLines}\n\n${unmergedSelected.length} branch(es) NOT merged into ${config.defaultMergeTarget}`,
      { borderColor: 'red', borderStyle: 'round', padding: 1, title: 'Unmerged Branches', titleAlignment: 'center' },
    ));

    const proceed = await confirm({
      message: 'Force-delete unmerged branches? This cannot be undone.',
      default: false,
      theme: confirmTheme,
    });

    if (!proceed) {
      console.log(chalk.yellow('Cancelled.'));
      return;
    }
  }

  const results = await deleteBranches(selectedBranches, cwd, false, dryRun, config);

  const deleted = results.filter(r => r.status === 'deleted' || r.status === 'would-delete');
  const skipped = results.filter(r => r.status !== 'deleted' && r.status !== 'would-delete');

  if (compact) {
    for (const r of deleted) console.log(chalk.green(`✓ ${r.branch}`));
    for (const r of skipped) console.log(chalk.yellow(`⚠ ${r.branch}: ${r.reason}`));
    if (!deleted.length && !skipped.length) console.log(chalk.dim('No results.'));
    return;
  }

  if (!deleted.length && !skipped.length) {
    console.log(chalk.dim('No results.'));
    return;
  }

  const lines = [];
  for (const r of deleted) lines.push(`  ${chalk.green('✓')} deleted  ${r.branch}`);
  for (const r of skipped) lines.push(`  ${chalk.yellow('⚠')} skipped  ${r.branch}  ${chalk.dim(`(${r.reason})`)}`);

  const summary = [];
  if (deleted.length) summary.push(chalk.green(`${deleted.length} deleted`));
  if (skipped.length) summary.push(chalk.yellow(`${skipped.length} skipped`));

  console.log('\n' + boxen([...lines, '', summary.join(', ')].join('\n'), {
    borderColor: skipped.length > 0 ? 'yellow' : 'green',
    borderStyle: 'round',
    padding: 1,
    title: 'Clean Results',
    titleAlignment: 'center',
  }));
}

async function flowCleanWorktrees(cwd, config, dryRun, compact) {
  console.log(chalk.cyan('\nFetching worktrees…'));
  const worktrees = await getWorktrees(cwd);

  const removable = worktrees.filter(wt => !wt.isMain);
  if (!removable.length) {
    console.log(chalk.yellow('No removable worktrees found.'));
    return;
  }

  const choices = [
    new Separator(' Select worktrees to remove'),
    ...removable.map(wt => ({
      name: wt.path,
      value: wt.path,
      description: wt.detached
        ? chalk.yellow(`[${wt.branch}]`) + '  ' + chalk.dim(wt.head?.slice(0, 8) || '')
        : chalk.green(`[${wt.branch}]`) + '  ' + chalk.dim(wt.head?.slice(0, 8) || ''),
    })),
  ];

  const selected = await checkbox({
    message: `Select worktrees to remove (${removable.length} found):`,
    choices,
    pageSize: 15,
    theme: checkboxTheme,
    shortcuts: { all: 'a', invert: 'i' },
  });

  if (!selected.length) {
    console.log(chalk.yellow('No worktrees selected.'));
    return;
  }

  const selectedWTs = removable.filter(wt => selected.includes(wt.path));
  const results = await removeWorktrees(selectedWTs, cwd, dryRun);

  const removed = results.filter(r => r.status === 'removed' || r.status === 'would-remove');
  const skipped = results.filter(r => r.status !== 'removed' && r.status !== 'would-remove');

  if (compact) {
    for (const r of removed) console.log(chalk.green(`✓ ${r.path}`));
    for (const r of skipped) console.log(chalk.yellow(`⚠ ${r.path}: ${r.reason}`));
    if (!removed.length && !skipped.length) console.log(chalk.dim('No results.'));
    return;
  }

  if (!removed.length && !skipped.length) {
    console.log(chalk.dim('No results.'));
    return;
  }

  const lines = [];
  for (const r of removed) lines.push(`  ${chalk.green('✓')} removed  ${r.path}`);
  for (const r of skipped) lines.push(`  ${chalk.yellow('⚠')} skipped  ${r.path}  ${chalk.dim(`(${r.reason})`)}`);

  const summary = [];
  if (removed.length) summary.push(chalk.green(`${removed.length} removed`));
  if (skipped.length) summary.push(chalk.yellow(`${skipped.length} skipped`));

  console.log('\n' + boxen([...lines, '', summary.join(', ')].join('\n'), {
    borderColor: skipped.length > 0 ? 'yellow' : 'green',
    borderStyle: 'round',
    padding: 1,
    title: 'Clean Results',
    titleAlignment: 'center',
  }));
}

async function flowListBranches(cwd, config, dryRun, compact) {
  const spin = spinner('Fetching branches…');
  await autoFetchIfEnabled(config, cwd, dryRun);
  const branches = await getBranches(config, cwd);
  spin.stop('');
  await displayBranchList(branches, config, compact);
}

async function flowListWorktrees(cwd, compact) {
  await displayWorktreeList(cwd, compact);
}

async function flowSearchDelete(cwd, config, dryRun, compact) {
  const spin = spinner('Fetching branches…');
  await autoFetchIfEnabled(config, cwd, dryRun);
  const branches = await getBranches(config, cwd);
  spin.stop('');

  const deletable = branches.filter(
    b => !b.protected && !b.isCurrent && !b.isWorktreeBranch,
  );

  if (!deletable.length) {
    console.log(chalk.yellow('No deletable branches found.'));
    return;
  }

  const selectedName = await search({
    message: 'Search branch to delete:',
    source: (term) => {
      const t = (term || '').toLowerCase();
      const matches = t
        ? deletable.filter(b => b.name.toLowerCase().includes(t))
        : deletable;
      return matches.map(b => ({
        name: b.name,
        value: b.name,
        description: coloredDescription(b),
      }));
    },
    pageSize: 15,
    theme: searchTheme,
  });

  if (!selectedName) {
    console.log(chalk.yellow('No branch selected.'));
    return;
  }

  const branch = deletable.find(b => b.name === selectedName);
  if (!branch) return;

  console.log(chalk.bold(`\n${branch.name}`));
  console.log(`  ${coloredDescription(branch)}`);

  if (!branch.merged) {
    if (branch.remoteExists) {
      console.log('\n' + boxen(
        chalk.red.bold('⚠ DANGER') + `\n\n  "${branch.name}" is NOT merged into ${config.defaultMergeTarget}.`,
        { borderColor: 'red', borderStyle: 'round', padding: 1 },
      ));

      const proceed = await confirm({
        message: 'Force-delete this branch?',
        default: false,
        theme: confirmTheme,
      });

      if (!proceed) {
        console.log(chalk.yellow('Cancelled.'));
        return;
      }
    } else {
      console.log(`\n  ${chalk.dim('ℹ')} "${branch.name}" has no remote counterpart and is NOT merged into ${config.defaultMergeTarget}.`);

      const proceed = await confirm({
        message: 'Delete this local-only branch?',
        default: false,
        theme: confirmTheme,
      });

      if (!proceed) {
        console.log(chalk.yellow('Cancelled.'));
        return;
      }
    }
  } else {
    const proceed = await confirm({
      message: `Delete branch "${branch.name}"?`,
      default: true,
      theme: confirmTheme,
    });

    if (!proceed) {
      console.log(chalk.yellow('Cancelled.'));
      return;
    }
  }

  const results = await deleteBranches([branch], cwd, !branch.merged, dryRun, config);

  if (compact) {
    for (const r of results) {
      if (r.status === 'deleted' || r.status === 'would-delete') {
        console.log(chalk.green(`✓ ${r.branch}`));
      } else {
        console.log(chalk.yellow(`⚠ ${r.branch}: ${r.reason}`));
      }
    }
    return;
  }

  const lines = [];
  for (const r of results) {
    if (r.status === 'deleted' || r.status === 'would-delete') {
      lines.push(`  ${chalk.green('✓')} ${r.status === 'would-delete' ? 'would-delete' : 'deleted'}  ${r.branch}`);
    } else {
      lines.push(`  ${chalk.yellow('⚠')} ${r.status}  ${r.branch}  ${chalk.dim(`(${r.reason})`)}`);
    }
  }

  console.log('\n' + boxen(lines.join('\n'), {
    borderColor: 'green',
    borderStyle: 'round',
    padding: 1,
    title: 'Result',
    titleAlignment: 'center',
  }));
}

// ─── CI / Non-interactive Mode ─────────────────────────────────────────────

async function ciMode(cwd, config, dryRun, force, jsonMode) {
  if (!dryRun) await autoFetchIfEnabled(config, cwd);

  const branches = await getBranches(config, cwd);
  const deletable = branches.filter(b => {
    if (b.protected || b.isCurrent || b.isWorktreeBranch) return false;
    if (b.prInfo) return false;
    if (!b.merged && !force && b.remoteExists) return false;
    return true;
  });

  const results = await deleteBranches(deletable, cwd, force, dryRun, config);

  if (jsonMode) {
    console.log(JSON.stringify(results, null, 2));
    return;
  }

  if (!results.length) {
    console.log(chalk.dim('No branches to clean.'));
    return;
  }

  const table = new Table({
    head: ['Branch', 'Status', 'Reason'],
    colWidths: [40, 12, 30],
    style: { head: ['cyan'], border: ['grey'], compact: false },
  });

  for (const r of results) {
    const icon = r.status === 'deleted' || r.status === 'would-delete' ? chalk.green('✓') : chalk.yellow('⚠');
    const statusStr = r.dryRun ? chalk.gray('dry-run') : r.status;
    table.push([r.branch, `${icon} ${statusStr}`, r.reason || '-']);
  }

  console.log(table.toString());
}

async function workspaceMode(configs, dryRun) {
  const cwd = process.cwd();
  const dirs = fs
    .readdirSync(cwd, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .filter(d => fs.existsSync(path.join(cwd, d, '.git')));

  if (!dirs.length) {
    console.log(chalk.yellow('No git repositories found in subdirectories.'));
    return;
  }

  for (const dir of dirs) {
    const repoPath = path.join(cwd, dir);
    console.log(chalk.bold(`\n${repoPath}`));
    const repoConfig = loadConfig(repoPath);
    await ciMode(repoPath, repoConfig, dryRun, configs.force, configs.json);
  }
}

// ─── Main Menu ─────────────────────────────────────────────────────────────

async function mainMenu(cwd, config, dryRun, compact) {
  const repoName = path.basename(cwd);
  const header = boxen(rainbow('ght') + chalk.dim(`  ·  ${repoName}`), {
    padding: { top: 1, bottom: 1, left: 3, right: 3 },
    borderStyle: 'round',
    borderColor: 'cyan',
    dimBorder: true,
    textAlignment: 'center',
  });

  console.log(header);

  while (true) {
    const action = await select({
      message: 'Choose an action:',
      choices: [
        new Separator('─ Actions ─'),
        { name: 'Clean Branches', value: 'clean-branches', description: 'Select & delete branches interactively' },
        { name: 'Clean Worktrees', value: 'clean-worktrees', description: 'Select & remove worktrees interactively' },
        new Separator('─ List ─'),
        { name: 'List Branches', value: 'list-branches', description: 'Color-coded branch status' },
        { name: 'List Worktrees', value: 'list-worktrees', description: 'Worktrees with branch info' },
        new Separator('─ Search ─'),
        { name: 'Search & Delete Branch', value: 'search-delete', description: 'Fuzzy search + single delete' },
        new Separator(),
        { name: 'Exit', value: 'exit' },
      ],
      pageSize: 10,
      theme: selectTheme,
    });

    switch (action) {
      case 'clean-branches':
        await flowCleanBranches(cwd, config, dryRun, compact);
        break;
      case 'clean-worktrees':
        await flowCleanWorktrees(cwd, config, dryRun, compact);
        break;
      case 'list-branches':
        await flowListBranches(cwd, config, dryRun, compact);
        break;
      case 'list-worktrees':
        await flowListWorktrees(cwd, compact);
        break;
      case 'search-delete':
        await flowSearchDelete(cwd, config, dryRun, compact);
        break;
      case 'exit':
        console.log(chalk.dim('Bye.'));
        return;
    }
  }
}

// ─── Entry ─────────────────────────────────────────────────────────────────

async function main() {
  const cwd = process.cwd();

  if (!fs.existsSync(path.join(cwd, '.git'))) {
    console.error(chalk.red('Not a git repository (or any parent).'));
    process.exit(1);
  }

  const { flags, options } = parseArgs(process.argv.slice(2));
  const config = loadConfig(cwd);

  if (options['--stale-days']) {
    config.staleDays = parseInt(options['--stale-days'], 10) || config.staleDays;
  }

  const dryRun = flags.has('--dry-run');
  const force = flags.has('--force');
  const jsonMode = flags.has('--json');
  const isCI = flags.has('--ci');
  const isWorkspace = flags.has('--workspace');
  const compact = flags.has('--compact');
  const pattern = options['--pattern'] || null;

  const noPrune = flags.has('--no-prune');
  if (noPrune) config.autoFetch = false;

  if (isWorkspace) {
    await workspaceMode({ force, json: jsonMode }, dryRun);
    return;
  }

  if (isCI) {
    if (pattern) {
      const branches = await getBranches(config, cwd, pattern);
      const deletable = branches.filter(b => {
        if (b.protected || b.isCurrent || b.isWorktreeBranch) return false;
        if (b.prInfo) return false;
        if (!b.merged && !force && b.remoteExists) return false;
        return true;
      });
      const results = await deleteBranches(deletable, cwd, force, dryRun, config);
      if (jsonMode) {
        console.log(JSON.stringify(results, null, 2));
      } else {
        const table = new Table({
          head: ['Branch', 'Status', 'Reason'],
          colWidths: [40, 12, 30],
          style: { head: ['cyan'], border: ['grey'], compact: false },
        });
        for (const r of results) {
          const icon = r.status === 'deleted' || r.status === 'would-delete' ? chalk.green('✓') : chalk.yellow('⚠');
          const statusStr = r.dryRun ? chalk.gray('dry-run') : r.status;
          table.push([r.branch, `${icon} ${statusStr}`, r.reason || '-']);
        }
        console.log(table.toString());
      }
    } else {
      await ciMode(cwd, config, dryRun, force, jsonMode);
    }
    return;
  }

  await mainMenu(cwd, config, dryRun, compact);
}

main();

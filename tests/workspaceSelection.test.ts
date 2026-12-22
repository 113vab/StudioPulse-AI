import test from 'node:test';
import assert from 'node:assert/strict';
import { selectProject } from '../src/lib/selectProject.ts';

const projects = [
  { id: 'mine', ownershipScope: 'personal', workspaceId: null, status: 'active' },
  { id: 'old', ownershipScope: 'workspace', workspaceId: 'a', status: 'archived' },
  { id: 'one', ownershipScope: 'workspace', workspaceId: 'a', status: 'active' },
  { id: 'two', ownershipScope: 'workspace', workspaceId: 'a', status: 'active' }
] as const;
const team = { id: 'a', workspaceType: 'shared' } as const;

test('personal and shared projects stay separate', () => {
  assert.equal(selectProject([...projects], team, 'mine'), 'one');
  assert.equal(selectProject([...projects], { id: 'p', workspaceType: 'personal' }, 'two'), 'mine');
});
test('empty or missing workspace clears selection', () => {
  assert.equal(selectProject([...projects], { ...team, id: 'b' }, 'mine'), null);
  assert.equal(selectProject([...projects], undefined), null);
});
test('refresh preserves only active projects in this workspace', () => {
  assert.equal(selectProject([...projects], team, 'two'), 'two');
  assert.equal(selectProject([...projects], team, 'old'), 'one');
});

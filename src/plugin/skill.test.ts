import { describe, expect, it } from 'vitest';
import type { SkillRegistration } from '../dsh/contracts.js';
import { SKILL_MANUAL, SKILL_NAME, skillRegistration } from './skill-manual.js';

/**
 * The host's skill-name grammar (`@deepseek-ai/dsh-skill`, 0.2.2-rc.5).
 * Duplicated here on purpose: the test is the only thing that would notice a
 * name the registry would reject at registration time.
 */
const HOST_SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * A local copy of the host's `validateDefinition`, the check that runs when a
 * skill is *loaded* rather than registered.
 *
 * The registry defaults `invocation` and `provider`, so this mirrors that and
 * validates the resulting definition exactly as the host does — including the
 * `source` check that the plugin used to fail:
 *
 *   `if (typeof source !== 'string') throw new TypeError(...)`
 *
 * A registration can pass `validateRuntimeSkill` (name, description,
 * invocation) and still be rejected here, which is what made the original bug
 * invisible until the model loaded the skill.
 */
function assertLoadable(registration: SkillRegistration): void {
  const definition = {
    ...registration,
    invocation: registration.invocation ?? { modelInvocable: true, userInvocable: true },
    provider: 'runtime',
  };
  expect(typeof definition.name).toBe('string');
  expect(HOST_SKILL_NAME.test(definition.name)).toBe(true);
  expect(typeof definition.description).toBe('string');
  expect(definition.description.length).toBeGreaterThan(0);
  expect(typeof definition.source).toBe('string');
  expect(definition.source.length).toBeGreaterThan(0);
  expect(typeof definition.provider).toBe('string');
  expect(typeof definition.content).toBe('string');
  expect(definition.content.length).toBeGreaterThan(0);
  if (definition.whenToUse !== undefined) expect(typeof definition.whenToUse).toBe('string');
  expect(typeof definition.invocation.modelInvocable).toBe('boolean');
  expect(typeof definition.invocation.userInvocable).toBe('boolean');
}

describe('skillRegistration', () => {
  it('produces a definition the host can load', () => {
    assertLoadable(skillRegistration());
  });

  it('labels its source, the field the host validates only at load time', () => {
    const registration = skillRegistration();
    expect(registration.source).toBe('runtime');
    expect(registration.source.trim()).not.toBe('');
  });

  it('registers under the name the catalog advertises', () => {
    const registration = skillRegistration();
    expect(registration.name).toBe(SKILL_NAME);
    expect(HOST_SKILL_NAME.test(registration.name)).toBe(true);
  });

  it('carries the manual as its body and stays model- and user-invocable', () => {
    const registration = skillRegistration();
    expect(registration.content).toBe(SKILL_MANUAL);
    expect(registration.content).toContain('## The loop: look, act once, read the surface');
    expect(registration.invocation).toEqual({ modelInvocable: true, userInvocable: true });
    expect(registration.whenToUse).toBeTypeOf('string');
  });
});

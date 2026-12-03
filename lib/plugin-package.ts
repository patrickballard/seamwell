import { SKILLS } from "./plugins-server";

/**
 * The Claude Code plugin in plugins/seamwell ships the same skills Seamwell writes into worktrees,
 * so people can use them in any project. Its SKILL.md files are generated from SKILLS (a test
 * keeps them identical): plugins/seamwell/skills/<name>/SKILL.md, named without the "seamwell-"
 * prefix because Claude Code already shows them as /seamwell:<name>.
 */
export function pluginSkillFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of Object.values(SKILLS)) {
    const name = s.name.replace(/^seamwell-/, "");
    out[`skills/${name}/SKILL.md`] = `---\nname: ${name}\ndescription: ${s.description}\n---\n\n${s.body}\n`;
  }
  return out;
}

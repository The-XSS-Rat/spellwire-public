// Prints the per-tick hash digest of fixed fights. Run in a separate process by the engine tests.
// With "party" as the first argument the fights are party fights.
import { fixedFight, fixedPartyFight, digest } from './gen.ts';
const args = process.argv.slice(2);
const party = args[0] === 'party';
const out: string[] = [];
for (const seed of party ? args.slice(1) : args) { const f = party ? fixedPartyFight(Number(seed)) : fixedFight(Number(seed)); out.push(`${seed}=${digest(f.hashes)}/${f.over}`); }
console.log(out.join(' '));

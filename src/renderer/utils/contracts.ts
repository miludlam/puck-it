import { Extension, FAStatus, FreeAgent, FreeAgentStatus, League, Pick, Player, Position } from '@/types';
import { ahlCapExemption, CAP_CEILING, formatCap, MAX_CONTRACTS, MAX_ROSTER, minSalary } from '@/utils/league';
import { NHL_SLOTS } from '@/utils/tradeBlock';

export const OUTLOOK_YEARS = 8;
export const UFA_AGE = 27;              // UFA at 27 (as of June 30 of the expiry year), else RFA
export const MAX_SALARY_SHARE = 0.2;   // of the cap
export const MAX_TERM_RESIGN = 8;       // re-signing your own player
export const MAX_TERM_FA = 7;           // signing someone else's

// What a contract costs against the NHL cap where the player plays, in a given season
export function capCharge(league: League, aav: number, season?: number): number {
    if (league === 'NHL') return aav;
    if (league === 'AHL') return Math.max(0, aav - ahlCapExemption(season));
    return 0; // ITS players aren't on the cap
}

// RFAs with a team holding their rights sign offer sheets, which that team can match
export const isOfferSheet = (fa: { fa_type: FAStatus; rights_team: string | null }) => fa.fa_type === 'RFA' && !!fa.rights_team;
// Signed by the player: accepted, or an offer sheet awaiting a match (planned for as ours)
export const isAgreed = (fa: FreeAgent) => fa.status === 'Accepted' || fa.status === 'Pending';

export const FREE_AGENT_STATUSES: FreeAgentStatus[] = ['Shortlisted', 'Offered', 'Pending', 'Accepted', 'Declined', 'Matched', 'Signed elsewhere'];
// Why a status can't be picked, or null. Offer sheets go Pending (his team can still match)
// rather than straight to Accepted; anything past Shortlisted needs terms on the table.
// (Spelled out: the draft `Pick` type shadows TypeScript's Pick utility here.)
export function statusBlocked(fa: { fa_type: FAStatus; rights_team: string | null; offer_aav: number | null; offer_years: number | null; status: FreeAgentStatus }, status: FreeAgentStatus): string | null {
    if (status === fa.status) return null;
    const sheet = isOfferSheet(fa);
    if ((status === 'Pending' || status === 'Matched') && !sheet) return 'Only for RFA offer sheets';
    if (status === 'Accepted' && sheet) return 'Offer sheets go to Pending until his team decides';
    if (['Offered', 'Pending', 'Accepted'].includes(status) && (fa.offer_aav === null || fa.offer_years === null))
        return 'Needs an offer AAV and years';
    return null;
}

export const seasonLabel = (season: number) => `${season}/${String(season + 1).slice(-2)}`;

// Age when the deal expires decides RFA vs UFA (accrued seasons aren't tracked)
export const ageAtExpiry = (p: Player) => p.age + Math.max(0, p.years_remaining - 1);
export function faStatusOf(p: Player, ext: Extension | null): { status: FAStatus; auto: boolean } {
    if (ext?.fa_status) return { status: ext.fa_status, auto: false };
    return { status: ageAtExpiry(p) >= UFA_AGE ? 'UFA' : 'RFA', auto: true };
}

/**
 * The roster once agreed deals take effect: extended players carry their new term (so
 * they're no longer expiring) and accepted free agents not yet signed join where they'd
 * play. For needs analysis — the draft planner weighs targets against this.
 */
export function rosterAfterDeals(players: Player[], extensions: Extension[], freeAgents: FreeAgent[]): Player[] {
    const accepted = new Map(extensions
        .filter(e => e.status === 'Accepted' && e.offer_aav !== null && e.offer_years !== null)
        .map(e => [e.player_id, e]));
    const extended = players.map(p => {
        const ext = accepted.get(p.id);
        return ext ? { ...p, years_remaining: Math.max(0, p.years_remaining) + ext.offer_years! } : p;
    });
    const signings = freeAgents
        .filter(fa => isAgreed(fa) && fa.offer_aav !== null && fa.offer_years !== null)
        .map((fa): Player => ({
            id: -fa.id, // never collides with a rostered player
            first_name: fa.first_name,
            last_name: fa.last_name,
            position: fa.position,
            position2: fa.position2,
            age: fa.age ?? 25,
            roster_league: fa.target_league,
            junior_league: null,
            overall: fa.overall ?? 70,
            potential_level: fa.potential_level ?? '' as Player['potential_level'],
            potential_chance: fa.potential_chance ?? '' as Player['potential_chance'],
            player_type: fa.player_type ?? '',
            role: fa.role ?? '',
            aav: fa.offer_aav!,
            years_remaining: fa.offer_years!,
            contract_type: fa.offer_type,
            clause: fa.offer_clause,
            waiver_eligible: 1,
            status: 'Active',
            notes: null,
            line_slot: null,
            line_league: null,
            on_block: 0,
            created_at: fa.created_at,
        }));
    return [...extended, ...signings];
}

export interface OutlookYear {
    season: number;
    cap: number;
    nhl: Record<'FWD' | 'DEF' | 'G', number>;
    nhlTotal: number;
    buried: number;         // AHL salary above the exemption
    extensions: number;     // accepted extensions kicking in, plus accepted FAs not yet signed
    committed: number;      // what counts against the cap from our contracts
    retained: number;       // salary retained in trades, also against the cap
    space: number;
    pending: number;        // outstanding offers (extensions and free agents)
    spaceIfAccepted: number;
    ahlSalary: number;
    itsSalary: number;
    contracts: number;      // NHL/AHL contracts (50 max)
    exempt: number;         // signed ITS players
    expiring: number;       // deals ending after this season with no extension agreed
}

export interface OutlookInput {
    players: Player[];
    extensions: Extension[];
    freeAgents: FreeAgent[];
    season: number;
    ceilingFor?: (season: number) => number; // the season's cap; default for all if omitted
    retainedFor?: (season: number) => number; // salary retained in trades; none if omitted
    // Leave an offer out, to judge it on its own
    excludePlayerId?: number;
    excludeFreeAgentId?: number;
}

const groupOf = (position: Position) =>
    position === 'G' ? 'G' : position === 'LD' || position === 'RD' ? 'DEF' : 'FWD';

/**
 * Year-by-year cap picture, like the spreadsheet's Contracts sheet: a contract with N
 * years remaining covers this season and the next N - 1. Accepted extensions start the
 * season after the current deal ends; offers still out are shown separately.
 */
export function capOutlook(input: OutlookInput): OutlookYear[] {
    const { players, season } = input;
    const extensionOf = new Map(input.extensions.map(e => [e.player_id, e]));
    const years: OutlookYear[] = [];

    for (let i = 0; i < OUTLOOK_YEARS; i++) {
        const y: OutlookYear = {
            season: season + i,
            cap: input.ceilingFor?.(season + i) ?? CAP_CEILING,
            nhl: { FWD: 0, DEF: 0, G: 0 }, nhlTotal: 0, buried: 0, extensions: 0, committed: 0,
            retained: input.retainedFor?.(season + i) ?? 0,
            space: 0, pending: 0, spaceIfAccepted: 0, ahlSalary: 0, itsSalary: 0,
            contracts: 0, exempt: 0, expiring: 0,
        };
        const countContract = (league: League) => league === 'ITS' ? y.exempt++ : y.contracts++;

        for (const p of players) {
            const ext = extensionOf.get(p.id);
            const covered = p.aav > 0 && p.years_remaining > i;
            if (covered) {
                if (p.roster_league === 'NHL') y.nhl[groupOf(p.position)] += p.aav;
                if (p.roster_league === 'AHL') { y.ahlSalary += p.aav; y.buried += capCharge('AHL', p.aav, y.season); }
                if (p.roster_league === 'ITS') y.itsSalary += p.aav;
                countContract(p.roster_league);
                if (p.years_remaining === i + 1 && ext?.status !== 'Accepted') y.expiring++;
            }

            // Extension terms run from the end of the current deal
            if (!ext || ext.offer_aav === null || ext.offer_years === null || p.id === input.excludePlayerId) continue;
            const start = Math.max(0, p.years_remaining);
            if (i < start || i >= start + ext.offer_years) continue;
            const charge = capCharge(p.roster_league, ext.offer_aav, y.season);
            if (ext.status === 'Accepted') {
                y.extensions += charge;
                countContract(p.roster_league);
                if (i === start + ext.offer_years - 1) y.expiring++;
            }
            else if (ext.status === 'Offered') y.pending += charge;
        }

        for (const fa of input.freeAgents) {
            if (fa.offer_aav === null || fa.offer_years === null || fa.id === input.excludeFreeAgentId) continue;
            if (i >= fa.offer_years) continue;
            const charge = capCharge(fa.target_league, fa.offer_aav, y.season);
            if (isAgreed(fa)) { y.extensions += charge; y.contracts++; }
            else if (fa.status === 'Offered') y.pending += charge;
        }

        y.nhlTotal = y.nhl.FWD + y.nhl.DEF + y.nhl.G;
        y.committed = y.nhlTotal + y.buried + y.extensions;
        y.space = y.cap - y.committed - y.retained;
        y.spaceIfAccepted = y.space - y.pending;
        years.push(y);
    }
    return years;
}

// Offer-sheet compensation for signing another team's RFA, by the offer's average value
// (total ÷ the lesser of term and 5). The game's thresholds; "current year" is the next draft.
const OFFER_SHEET_TIERS: { upTo: number; rounds: number[] }[] = [
    { upTo: 1.539, rounds: [] },
    { upTo: 2.333, rounds: [3] },
    { upTo: 4.667, rounds: [2] },
    { upTo: 7.001, rounds: [1, 3] },
    { upTo: 9.335, rounds: [1, 2, 3] },
    { upTo: 11.668, rounds: [1, 1, 2, 3] },  // this year's 1st, 2nd, 3rd and next year's 1st
    { upTo: Infinity, rounds: [1, 1, 1, 1] }, // the next four 1sts (offers top out at $20.300M)
];
// Rounded to the thousand, like contracts, so an offer right on a threshold lands in its tier
export const offerSheetValue = (aav: number, years: number) => Math.round((aav * years) / Math.min(years, 5) * 1000) / 1000;
export const offerSheetCompensation = (aav: number, years: number) =>
    OFFER_SHEET_TIERS.find(t => offerSheetValue(aav, years) <= t.upTo)!.rounds;

// Without a known floor, offers under 90% of the ask are assumed refused
export const NEGOTIABLE_SHARE = 0.9;
export const negotiableFloor = (askingAav: number) => Math.ceil(askingAav * NEGOTIABLE_SHARE * 1000) / 1000;

export interface NegotiatedTerms { aav: number; years: number; rounds: number[] }

/**
 * The cheapest offer-sheet tier reachable by talking the AAV down no further than
 * `floorAav`, or by cutting a term over five years to five (the value divides by at most
 * five). Null when nothing cheaper is in reach.
 */
export function cheaperOfferSheet(aav: number, years: number, floorAav: number): NegotiatedTerms | null {
    const current = OFFER_SHEET_TIERS.findIndex(t => offerSheetValue(aav, years) <= t.upTo);
    const terms = years > 5 ? [years, 5] : [years]; // keep the term if that's enough
    for (let i = 0; i < current; i++) {
        for (const y of terms) {
            const maxAav = Math.floor(OFFER_SHEET_TIERS[i].upTo * Math.min(y, 5) / y * 1000) / 1000;
            if (maxAav >= Math.min(floorAav, aav)) return { aav: Math.min(aav, maxAav), years: y, rounds: OFFER_SHEET_TIERS[i].rounds };
        }
    }
    return null;
}

export interface CompensationPick {
    year: number;          // 4-digit draft year
    round: number;
    owned: boolean;        // still ours (offer sheets must use our own original picks)
    holder: string | null; // team holding it when it's not ours; null if not on record
}

/**
 * The picks an offer sheet hands over. Multiple 1sts come from consecutive drafts. `picks`
 * is every pick on record, so a missing one shows who to trade with to get it back.
 */
export function offerSheetPicks(aav: number, years: number, picks: Pick[], myTeam: string | null, draftYear: number): CompensationPick[] {
    const normalize = (y: number) => y < 100 ? 2000 + y : y;
    const seen: Record<number, number> = {};
    return offerSheetCompensation(aav, years).map(round => {
        const year = draftYear + (seen[round] ?? 0);
        seen[round] = (seen[round] ?? 0) + 1;
        const pick = picks.find(p => normalize(p.year) === year && p.round === round && p.original_owner === myTeam);
        const owned = !!pick && pick.current_owner === myTeam;
        return { year, round, owned, holder: owned ? null : pick?.current_owner ?? null };
    });
}

/**
 * Picks on record with those owed by pending offer sheets moved to the team holding the
 * player's rights, so another offer sheet can't count on them. `excludeId` skips one agent.
 */
export function picksAfterPendingSheets(picks: Pick[], freeAgents: FreeAgent[], myTeam: string | null, draftYear: number, excludeId?: number): Pick[] {
    let result = picks;
    for (const fa of freeAgents) {
        if (fa.status !== 'Pending' || !isOfferSheet(fa) || fa.offer_aav === null || fa.offer_years === null || fa.id === excludeId) continue;
        const owed = offerSheetPicks(fa.offer_aav, fa.offer_years, result, myTeam, draftYear).filter(c => c.owned);
        const normalize = (y: number) => y < 100 ? 2000 + y : y;
        result = result.map(p => p.original_owner === myTeam && owed.some(c => c.year === normalize(p.year) && c.round === p.round)
            ? { ...p, current_owner: fa.rights_team! } : p);
    }
    return result;
}

// "At $6.250M–$7.001M (82–92% of the ask)", or "At ≤$2.333M (91% of the ask)" with no
// floor below it; "over 5 years" when the term has to come down
export function negotiatedLabel(t: NegotiatedTerms, years: number, askingAav: number | null, floorAav?: number): string {
    const low = floorAav !== undefined && floorAav < t.aav ? floorAav : null;
    const pct = (v: number) => askingAav ? Math.round(v / askingAav * 100) : 0;
    const range = low !== null ? `${formatCap(low)}–${formatCap(t.aav)}` : `≤${formatCap(t.aav)}`;
    const share = askingAav ? ` (${low !== null ? `${pct(low)}–` : ''}${pct(t.aav)}% of the ask)` : '';
    return `At ${range}${t.years !== years ? ` over ${t.years} years` : ''}${share}`;
}

export const pickLabel = (p: { year: number; round: number }) => `${p.year} ${roundLabel(p.round)}`;

export type ImpactTone = 'good' | 'warn' | 'bad' | 'info';
export interface ImpactNote { tone: ImpactTone; text: string }

export interface OfferImpactInput extends OutlookInput {
    aav: number | null;
    years: number | null;
    askingAav: number | null;
    askingYears: number | null;
    minAav?: number | null;     // lowest they'd take, if known (free agents)
    league: League;
    position: Position;
    startOffset: number;        // seasons until the deal starts (extensions start after the current one)
    currentAav?: number;        // extensions: what they make now
    isNewContract: boolean;     // free agents add a contract and a roster spot
    rfaCompensation: boolean;   // signing another team's RFA
    picks: Pick[];              // every pick on record, to check offer-sheet compensation
    teamName?: (id: string) => string;
    myTeam: string | null;
    draftYear: number;          // next draft (4-digit)
}

const roundLabel = (r: number) => ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th'][r - 1] ?? `${r}th`;

/** What signing this offer would mean: against the ask, the cap each year, limits, and fit. */
export function offerImpact(input: OfferImpactInput): ImpactNote[] {
    const notes: ImpactNote[] = [];
    const { aav, years } = input;
    if (aav === null || years === null || aav <= 0 || years <= 0) {
        return [{ tone: 'info', text: 'Enter an offer (AAV and years) to see its impact.' }];
    }

    // Against what they want
    if (input.askingAav) {
        const pct = Math.round((aav / input.askingAav) * 100);
        if (pct >= 100) notes.push({ tone: 'good', text: `Meets the ask (${formatCap(input.askingAav)})` });
        else if (input.minAav != null ? aav >= input.minAav : pct >= NEGOTIABLE_SHARE * 100) {
            notes.push({ tone: 'warn', text: `${pct}% of the ask (${formatCap(input.askingAav)}) — may need a bump` });
        }
        else notes.push({ tone: 'bad', text: `Only ${pct}% of the ask (${formatCap(input.askingAav)})${input.minAav != null ? `, under his ${formatCap(input.minAav)} lowest` : ''} — likely refused` });
    }
    if (input.askingYears && input.askingYears !== years) {
        notes.push({ tone: 'warn', text: `Wants ${input.askingYears} year${input.askingYears === 1 ? '' : 's'}, offer is ${years}` });
    }
    if (input.currentAav !== undefined && input.currentAav > 0) {
        const diff = aav - input.currentAav;
        notes.push({ tone: 'info', text: `${diff >= 0 ? 'Raise' : 'Cut'} of ${formatCap(Math.abs(diff))} on today's ${formatCap(input.currentAav)}` });
    }

    // League limits (the max is a share of the cap in the deal's first season)
    const outlook = capOutlook(input);
    const maxSalary = (outlook[input.startOffset]?.cap ?? CAP_CEILING) * MAX_SALARY_SHARE;
    const startSeason = input.season + input.startOffset;
    if (aav < minSalary(startSeason)) notes.push({ tone: 'bad', text: `Below the ${formatCap(minSalary(startSeason))} league minimum` });
    if (aav > maxSalary) notes.push({ tone: 'bad', text: `Above the ${formatCap(maxSalary)} max (20% of the cap)` });
    const maxTerm = input.isNewContract ? MAX_TERM_FA : MAX_TERM_RESIGN;
    if (years > maxTerm) notes.push({ tone: 'bad', text: `Longer than the ${maxTerm}-year max term` });

    // Cap, each season the deal covers (within the outlook)
    const charge = capCharge(input.league, aav, startSeason);
    if (input.league !== 'NHL') {
        notes.push({ tone: 'info', text: charge > 0
            ? `${formatCap(charge)} of it counts against the cap while in the AHL`
            : input.league === 'AHL' ? 'Buried in the AHL — no cap hit' : 'ITS — no cap hit' });
    }
    const covered = outlook.slice(input.startOffset, input.startOffset + years);
    if (charge > 0 && covered.length) {
        const first = covered[0];
        const firstSpace = first.space - charge;
        const tightest = covered.reduce((min, y) => (y.space < min.space ? y : min));
        const tightSpace = tightest.space - charge;
        const firstText = `${seasonLabel(first.season)} space after: ${formatCap(firstSpace)}`;
        notes.push({ tone: firstSpace < 0 ? 'bad' : firstSpace < 2 ? 'warn' : 'good', text: firstText });
        if (tightest !== first) {
            notes.push({
                tone: tightSpace < 0 ? 'bad' : tightSpace < 2 ? 'warn' : 'info',
                text: `Tightest year: ${seasonLabel(tightest.season)} at ${formatCap(tightSpace)}`,
            });
        }
        if (first.pending > 0) {
            const ifAll = first.spaceIfAccepted - charge;
            notes.push({ tone: ifAll < 0 ? 'warn' : 'info', text: `${formatCap(ifAll)} if every other open offer is accepted too` });
        }
    }

    // Contracts and roster spots
    if (input.isNewContract) {
        const contracts = outlook[0].contracts + (input.league === 'ITS' ? 0 : 1);
        if (contracts > MAX_CONTRACTS) notes.push({ tone: 'bad', text: `${contracts} contracts — over the ${MAX_CONTRACTS} limit` });
        else notes.push({ tone: 'info', text: `${contracts} of ${MAX_CONTRACTS} contracts after signing` });

        if (input.league === 'NHL') {
            const roster = input.players.filter(p => p.roster_league === 'NHL' && p.status !== 'Injured').length + 1;
            if (roster > MAX_ROSTER) notes.push({ tone: 'warn', text: `NHL roster goes to ${roster} — someone has to go down` });
            const atPosition = input.players.filter(p => p.roster_league === 'NHL' && p.position === input.position).length;
            const slots = NHL_SLOTS[input.position];
            if (atPosition < slots) notes.push({ tone: 'good', text: `Fills an NHL need at ${input.position} (${atPosition}/${slots} spots)` });
            else if (atPosition >= slots + 1) notes.push({ tone: 'warn', text: `Crowds ${input.position} (${atPosition} for ${slots} spots)` });
        }
    }

    // Offer sheets cost picks — they must be your own, from the next drafts
    if (input.rfaCompensation) {
        const comp = offerSheetPicks(aav, years, input.picks, input.myTeam, input.draftYear);
        if (!comp.length) {
            notes.push({ tone: 'good', text: 'Offer sheet: no compensation at this value' });
        } else {
            const missing = comp.filter(c => !c.owned)
                .map(c => `${pickLabel(c)}${c.holder ? ` (held by ${input.teamName?.(c.holder) ?? c.holder})` : ''}`);
            const list = comp.map(c => roundLabel(c.round)).join(' + ');
            const value = formatCap(offerSheetValue(aav, years));
            notes.push(missing.length
                ? { tone: 'bad', text: `Offer sheet costs ${list} (at ${value}) — you don't own your ${missing.join(', ')}. Trade it back, or trade for his rights instead` }
                : { tone: 'warn', text: `Offer sheet costs your ${list} (at ${value})` });

            // A little lower (within reach of the ask) may drop a tier
            const floor = input.minAav ?? (input.askingAav ? negotiableFloor(input.askingAav) : aav);
            const cheaper = cheaperOfferSheet(aav, years, floor);
            if (cheaper) notes.push({ tone: 'info', text: `${negotiatedLabel(cheaper, years, input.askingAav, floor)} drops it to ${cheaper.rounds.length ? cheaper.rounds.map(roundLabel).join(' + ') : 'no compensation'}` });
        }
    }

    return notes;
}

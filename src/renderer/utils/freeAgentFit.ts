import { Extension, FreeAgent, LineLeague, Pick, Player, Position, TeamStatus } from '@/types';
import { capCharge, capOutlook, cheaperOfferSheet, CompensationPick, negotiableFloor, negotiatedLabel, offerSheetPicks, OutlookInput, pickLabel, picksAfterPendingSheets, rosterAfterDeals } from '@/utils/contracts';
import { analyzeRoster, groupOf, isNhlPotential, TYPE_NAMES } from '@/utils/draftTargets';
import { ahlCapExemption, formatCap, MAX_CONTRACTS } from '@/utils/league';
import { NHL_SLOTS } from '@/utils/tradeBlock';

// Off-season free agency: who's leaving, the NHL and AHL holes that leaves, and which
// shortlisted free agents fill them best — with whether each deal is actually doable.

const POSITIONS = Object.keys(NHL_SLOTS) as Position[];
// The AHL dresses the same 12F / 6D / 2G
const SLOTS: Record<LineLeague, Record<Position, number>> = { NHL: NHL_SLOTS, AHL: NHL_SLOTS };
const YOUNG_AGE = 23;
const VETERAN_AGE = 30;
// What giving up each round in an offer sheet costs the ranking
const PICK_COST: Record<number, number> = { 1: 1, 2: 0.5, 3: 0.25 };
const name = (p: { first_name: string; last_name: string }) => `${p.first_name.charAt(0)}. ${p.last_name}`;

export interface Departure {
    player: Player;
    inTalks: boolean; // still negotiating or an offer out, so they may yet stay
}

export interface SlotNeed {
    league: LineLeague;
    position: Position;
    slots: number;
    staying: Player[]; // best first
    open: number;
    weakest: Player | null; // the spot an upgrade would replace
}

/**
 * Players with no deal for next season: contracts run out (0 years) without an accepted
 * extension, or ones we've let go or who declined. Signed prospects in ITS aren't counted.
 */
export function departures(players: Player[], extensions: Extension[]): Departure[] {
    const extOf = new Map(extensions.map(e => [e.player_id, e]));
    return players
        .filter(p => p.roster_league !== 'ITS')
        .flatMap(p => {
            const ext = extOf.get(p.id);
            if (ext?.status === 'Letting go' || ext?.status === 'Declined') return [{ player: p, inTalks: false }];
            if (p.years_remaining > 0 || ext?.status === 'Accepted') return [];
            return [{ player: p, inTalks: ext?.status === 'Negotiating' || ext?.status === 'Offered' }];
        });
}

/** Next season's NHL and AHL roster once deals and departures play out, by position */
export function slotNeeds(staying: Player[]): SlotNeed[] {
    return (['NHL', 'AHL'] as LineLeague[]).flatMap(league => POSITIONS.map(position => {
        const atPosition = staying
            .filter(p => p.roster_league === league && p.position === position)
            .sort((a, b) => b.overall - a.overall);
        const slots = SLOTS[league][position];
        return {
            league, position, slots,
            staying: atPosition,
            open: Math.max(0, slots - atPosition.length),
            weakest: atPosition.length >= slots ? atPosition[slots - 1] : null,
        };
    }));
}

export type FitTone = 'good' | 'warn' | 'bad';
export interface Feasibility { tone: FitTone; text: string }

export interface FreeAgentFit {
    agent: FreeAgent;
    score: number;
    reasons: string[];
    feasibility: Feasibility[];
    feasible: boolean;        // nothing blocking
    terms: { aav: number; years: number; source: 'offer' | 'asking' } | null;
    compensation: CompensationPick[];      // at the terms
    negotiated: { aav: number; years: number; compensation: CompensationPick[] } | null; // a cheaper tier within reach
}

export interface FitInput extends Omit<OutlookInput, 'players' | 'extensions' | 'freeAgents'> {
    players: Player[];
    extensions: Extension[];
    freeAgents: FreeAgent[];
    status: TeamStatus;
    picks: Pick[];
    myTeam: string | null;
    draftYear: number;
    teamName: (id: string) => string;
}

export interface FreeAgencyReport {
    departures: Departure[];
    needs: SlotNeed[];
    fits: FreeAgentFit[];
    capSpace: number; // next season, after accepted deals
}

/** Rank shortlisted free agents (and open offers) by how well they fill next season's gaps */
export function analyzeFreeAgency(input: FitInput): FreeAgencyReport {
    const gone = departures(input.players, input.extensions);
    const goneIds = new Set(gone.map(d => d.player.id));
    const staying = rosterAfterDeals(input.players, input.extensions, input.freeAgents).filter(p => !goneIds.has(p.id));
    const needs = slotNeeds(staying);
    const needOf = (league: LineLeague, position: Position) => needs.find(n => n.league === league && n.position === position)!;
    const roster = analyzeRoster(staying);

    // Space and contracts next season, with accepted deals counted and open offers not
    const outlook = capOutlook({ ...input });
    const year = outlook[0];
    const goneCap = gone.filter(d => d.player.years_remaining > 0)
        .reduce((sum, d) => sum + capCharge(d.player.roster_league, d.player.aav, year.season), 0);
    const goneContracts = gone.filter(d => d.player.years_remaining > 0).length;
    const capSpace = year.space + goneCap;

    const candidates = input.freeAgents.filter(fa => fa.status === 'Shortlisted' || fa.status === 'Offered');
    const picks = picksAfterPendingSheets(input.picks, input.freeAgents, input.myTeam, input.draftYear);
    const fits = candidates.map((fa): FreeAgentFit => {
        const reasons: string[] = [];
        let score = 0;
        const league = fa.target_league;
        const need = needOf(league, fa.position);
        const overall = fa.overall ?? null;

        // Filling a hole beats an upgrade beats depth. A second position can fill one too.
        const second = fa.position2 ? needOf(league, fa.position2) : null;
        if (need.open > 0) {
            score += 3;
            reasons.push(`Fills an open ${league} ${fa.position} spot (${need.staying.length} of ${need.slots} filled)`);
        } else if (second && second.open > 0) {
            score += 2.5;
            reasons.push(`Can fill an open ${league} ${second.position} spot (${second.staying.length} of ${second.slots} filled)`);
        } else if (need.weakest && overall !== null && overall > need.weakest.overall) {
            const diff = overall - need.weakest.overall;
            score += Math.min(2.5, diff * 0.4);
            reasons.push(`Upgrade on ${name(need.weakest)} (${need.weakest.overall} → ${overall})`);
        } else {
            score -= 0.5;
            reasons.push(`${league} ${fa.position} is full (${need.staying.length} for ${need.slots})`);
        }

        // Signed for one league, but the other has a hole he could fill
        const other = needOf(league === 'NHL' ? 'AHL' : 'NHL', fa.position);
        if (need.open === 0 && other.open > 0) reasons.push(`${other.league} has ${other.open} open ${fa.position} spot${other.open === 1 ? '' : 's'}`);

        const typeNeed = fa.player_type && roster.types.find(t => t.type === fa.player_type && t.group === groupOf(fa.position));
        if (typeNeed && typeNeed.score > 0) {
            score += Math.min(1, typeNeed.score * 8);
            reasons.push(`Short on ${TYPE_NAMES[typeNeed.type] ?? typeNeed.type} (${typeNeed.have} of ${typeNeed.want})`);
        }

        const age = fa.age ?? null;
        if (age !== null && age <= YOUNG_AGE && isNhlPotential(groupOf(fa.position), fa.potential_level)) {
            const pipeline = roster.positions[fa.position];
            score += pipeline.score > 0 ? 1 : 0.5;
            reasons.push(`${age} with ${fa.potential_level} potential${pipeline.score > 0 ? ` — ${fa.position} pipeline is thin` : ''}`);
        }
        if (age !== null && age >= VETERAN_AGE) {
            if (input.status === 'Rebuild') { score -= 1; reasons.push(`${age} — a veteran for a rebuilding team`); }
            else if (input.status === 'Contender' && need.open > 0) { score += 0.5; reasons.push(`${age}, a proven veteran for a contender`); }
        }

        // Feasibility, on the offer if there is one, otherwise the asking price
        const feasibility: Feasibility[] = [];
        const terms = fa.offer_aav !== null && fa.offer_years !== null
            ? { aav: fa.offer_aav, years: fa.offer_years, source: 'offer' as const }
            : fa.asking_aav !== null && fa.asking_years !== null
                ? { aav: fa.asking_aav, years: fa.asking_years, source: 'asking' as const }
                : null;
        let compensation: CompensationPick[] = [];
        let negotiated: FreeAgentFit['negotiated'] = null;

        if (!terms) {
            feasibility.push({ tone: 'warn', text: 'No asking price yet — cap fit unknown' });
        } else {
            // How far talks can go: the lowest offer read off the game's interest gauges, else
            // 90% of the ask (or the offer, with no ask to go on)
            const floor = fa.min_aav ?? (fa.asking_aav !== null ? negotiableFloor(fa.asking_aav) : terms.aav);
            const shareOfAsk = (aav: number) => fa.asking_aav ? ` (${Math.round(aav / fa.asking_aav * 100)}% of the ask)` : '';

            const charge = capCharge(league, terms.aav, year.season);
            const left = capSpace - charge;
            // The most he could make and still fit
            const fitAav = Math.floor((league === 'AHL' ? capSpace + ahlCapExemption(year.season) : capSpace) * 1000) / 1000;
            if (charge === 0) feasibility.push({ tone: 'good', text: 'Buried in the AHL — no cap hit' });
            else if (left >= 0) feasibility.push({ tone: left < 2 ? 'warn' : 'good', text: `${formatCap(left)} cap space left after` });
            else if (fitAav >= floor && fitAav > 0) feasibility.push({ tone: 'warn', text: `${formatCap(-left)} over the cap at ${formatCap(terms.aav)} — fits if talked down to ≤${formatCap(fitAav)}${shareOfAsk(fitAav)}` });
            else feasibility.push({ tone: 'bad', text: `${formatCap(-left)} over the cap at ${formatCap(terms.aav)}` });

            if (fa.fa_type === 'RFA') {
                compensation = offerSheetPicks(terms.aav, terms.years, picks, input.myTeam, input.draftYear);
                const rights = fa.rights_team ? input.teamName(fa.rights_team) : 'his team';
                const cheaper = compensation.length ? cheaperOfferSheet(terms.aav, terms.years, floor) : null;
                if (cheaper) {
                    negotiated = { aav: cheaper.aav, years: cheaper.years, compensation: offerSheetPicks(cheaper.aav, cheaper.years, picks, input.myTeam, input.draftYear) };
                }
                const costs = (comp: CompensationPick[]) => comp.length ? comp.map(pickLabel).join(' + ') : 'no compensation';
                const lower = negotiated && `${negotiatedLabel(cheaper!, terms.years, fa.asking_aav, floor)} it's ${costs(negotiated.compensation)}`;

                if (!compensation.length) {
                    feasibility.push({ tone: 'good', text: 'Offer sheet: no compensation at this value' });
                } else {
                    const missing = compensation.filter(c => !c.owned);
                    const list = costs(compensation);
                    if (!missing.length) {
                        feasibility.push({ tone: 'warn', text: `Offer sheet costs ${list} to ${rights}${lower ? `. ${lower}` : ''}` });
                    } else if (negotiated && negotiated.compensation.every(c => c.owned)) {
                        // Blocked as asked, but a cheaper tier only uses picks we hold
                        feasibility.push({ tone: 'warn', text: `Offer sheet needs ${list} as asked, and you don't hold your ${missing.map(pickLabel).join(', ')}. ${lower}` });
                    } else {
                        const where = missing.map(c => `${pickLabel(c)}${c.holder ? ` (with ${input.teamName(c.holder)})` : ''}`).join(', ');
                        feasibility.push({ tone: 'bad', text: `Offer sheet needs ${list}; you don't hold ${where}. Trade it back, or trade ${rights} for his rights` });
                    }
                }
                // Picks handed over count against him, at the cheapest terms in reach
                const paid = negotiated && negotiated.compensation.every(c => c.owned) ? negotiated.compensation : compensation;
                score -= paid.reduce((sum, c) => sum + (PICK_COST[c.round] ?? 0), 0);
            }
        }

        const contracts = year.contracts - goneContracts + 1;
        if (contracts > MAX_CONTRACTS) feasibility.push({ tone: 'bad', text: `${contracts} contracts — over the ${MAX_CONTRACTS} limit` });

        return { agent: fa, score, reasons, feasibility, feasible: !feasibility.some(f => f.tone === 'bad'), terms, compensation, negotiated };
    }).sort((a, b) => Number(b.feasible) - Number(a.feasible) || b.score - a.score);

    return { departures: gone, needs, fits, capSpace };
}

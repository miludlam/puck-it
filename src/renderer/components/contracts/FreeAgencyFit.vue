<script setup lang="ts">
import { computed, ref } from 'vue';
import { useCapStore, useContractStore, useFranchiseStore, usePickStore, usePlayerStore } from '@/stores';
import { FreeAgent } from '@/types';
import { analyzeFreeAgency, FitTone } from '@/utils/freeAgentFit';
import { seasonLabel } from '@/utils/contracts';
import { formatCap } from '@/utils/league';

// Next season's gaps after departures, and the shortlisted free agents that fill them best
const emit = defineEmits<{ edit: [agent: FreeAgent] }>();

const playerStore = usePlayerStore();
const contractStore = useContractStore();
const franchiseStore = useFranchiseStore();
const capStore = useCapStore();
const pickStore = usePickStore();

const season = computed(() => franchiseStore.franchise?.season ?? 25);
const teamName = (id: string) => franchiseStore.teams.find(t => t.id === id)?.name ?? id;

const report = computed(() => analyzeFreeAgency({
    players: playerStore.players,
    extensions: contractStore.extensions,
    freeAgents: contractStore.freeAgents,
    season: season.value,
    ceilingFor: capStore.ceilingFor,
    retainedFor: capStore.retainedFor,
    status: franchiseStore.franchise?.team_status ?? 'Bubble',
    picks: pickStore.picks,
    myTeam: franchiseStore.franchise?.team_id ?? null,
    draftYear: 2000 + season.value + 1,
    teamName,
}));

const openNeeds = computed(() => report.value.needs.filter(n => n.open > 0));
const departureTitle = computed(() => report.value.departures
    .map(d => `${d.player.first_name} ${d.player.last_name} (${d.player.roster_league} ${d.player.position})${d.inTalks ? ' — still in talks' : ''}`)
    .join('\n'));

const showAll = ref(false);
const SHOWN = 5;
const fits = computed(() => showAll.value ? report.value.fits : report.value.fits.slice(0, SHOWN));

const TONE_CLASS: Record<FitTone, string> = {
    good: 'text-emerald-300/90',
    warn: 'text-amber-300/90',
    bad: 'text-rose-300',
};
const TONE_ICON: Record<FitTone, string> = { good: '✓', warn: '!', bad: '✖' };
</script>

<template>
    <div class="rounded-xl border border-slate-700/60 bg-slate-800/20 p-4 space-y-3">
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            <h3 class="font-medium text-slate-400 uppercase tracking-wider">Free agency fit · {{ seasonLabel(season) }}</h3>
            <span class="text-slate-500">
                Cap space <span :class="report.capSpace < 0 ? 'text-rose-400' : 'text-slate-200'">{{ formatCap(report.capSpace) }}</span>
            </span>
            <span v-if="report.departures.length" class="text-slate-500 cursor-help" :title="departureTitle">
                Leaving <span class="text-slate-200">{{ report.departures.length }}</span>
                <template v-if="report.departures.some(d => d.inTalks)"> ({{ report.departures.filter(d => d.inTalks).length }} still in talks)</template>
            </span>
            <span class="flex flex-wrap items-center gap-1.5">
                <span class="text-slate-500">Open spots:</span>
                <span
                    v-for="n in openNeeds"
                    :key="`${n.league}${n.position}`"
                    class="px-2 py-0.5 rounded border"
                    :class="n.league === 'NHL' ? 'bg-rose-500/10 border-rose-500/20 text-rose-300' : 'bg-slate-700/40 border-slate-600 text-slate-300'"
                    :title="n.staying.map(p => `${p.first_name} ${p.last_name} (${p.overall})`).join('\n') || 'Nobody signed'"
                >{{ n.league }} {{ n.position }} {{ n.staying.length }}/{{ n.slots }}</span>
                <span v-if="!openNeeds.length" class="text-slate-600">none</span>
            </span>
        </div>

        <div v-if="!report.fits.length" class="text-xs text-slate-600">
            Shortlist free agents to see how they fit.
        </div>
        <table v-else class="w-full text-sm border-collapse">
            <tbody>
                <tr
                    v-for="(f, i) in fits"
                    :key="f.agent.id"
                    class="border-t border-slate-800 align-top"
                    :class="{ 'opacity-60': !f.feasible }"
                >
                    <td class="py-2 pr-2 w-6 text-xs text-slate-600 tabular-nums">{{ i + 1 }}</td>
                    <td class="py-2 pr-3 whitespace-nowrap">
                        <button class="text-slate-200 hover:text-sky-300 transition-colors" @click="emit('edit', f.agent)">
                            {{ f.agent.first_name }} {{ f.agent.last_name }}
                        </button>
                        <div class="text-xs text-slate-500">
                            {{ f.agent.position }}{{ f.agent.position2 ? `/${f.agent.position2}` : '' }} · {{ f.agent.overall ?? '—' }} OVR · {{ f.agent.fa_type }} → {{ f.agent.target_league }}
                        </div>
                        <div v-if="f.terms" class="text-xs text-slate-500">
                            {{ formatCap(f.terms.aav) }} × {{ f.terms.years }}
                            <span class="text-slate-600">({{ f.terms.source }})</span>
                        </div>
                    </td>
                    <td class="py-2 pr-3 text-xs text-slate-400">{{ f.reasons.join(' · ') }}</td>
                    <td class="py-2 text-xs w-[38%]">
                        <div v-for="(n, j) in f.feasibility" :key="j" :class="TONE_CLASS[n.tone]">
                            <span class="inline-block w-3">{{ TONE_ICON[n.tone] }}</span>{{ n.text }}
                        </div>
                    </td>
                </tr>
            </tbody>
        </table>
        <button
            v-if="report.fits.length > SHOWN"
            class="text-xs text-slate-500 hover:text-slate-300 transition-colors"
            @click="showAll = !showAll"
        >{{ showAll ? 'Show top 5' : `Show all ${report.fits.length}` }}</button>

        <p class="text-xs text-slate-600">
            Ranked by fit with next season's NHL/AHL gaps, player-type mix and pipeline; deals that can't be done
            (over the cap, missing offer-sheet picks) sort last. Uses the offer if one is made, otherwise the asking price.
        </p>
    </div>
</template>

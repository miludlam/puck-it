<script setup lang="ts">
import { computed, ref } from 'vue';
import { useContractStore, useFranchiseStore, usePlayerStore } from '@/stores';
import { Game } from '@/types';
import { GAMES } from '@/utils/league';

const franchiseStore = useFranchiseStore();
const playerStore = usePlayerStore();
const contractStore = useContractStore();

const season = ref<number>(franchiseStore.franchise?.season ?? 25);
const selectedTeamID = ref<string | null>(franchiseStore.franchise?.team_id ?? null);
const name = ref(franchiseStore.franchise?.name ?? '');
const game = ref<Game>(franchiseStore.franchise?.game ?? 27);

// Moving the season forward rolls contracts over once per season passed
const seasonsAdvanced = computed(() =>
    franchiseStore.franchise && typeof season.value === 'number' ? Math.max(0, season.value - franchiseStore.franchise.season) : 0
);
const extensionsStarting = computed(() => contractStore.extensions.filter(e => {
    const p = playerStore.players.find(p => p.id === e.player_id);
    return e.status === 'Accepted' && e.offer_aav !== null && e.offer_years !== null
        && !!p && p.years_remaining <= seasonsAdvanced.value;
}).length);

// CSS constants
const inputClass = "w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-sky-500";
const formGroupHeader = "text-xs font-medium text-slate-500 uppercase tracking-wider mb-3";

const emit = defineEmits<{
    close: [];
}>();

async function save() {
    if (selectedTeamID.value && season.value) {
        await franchiseStore.update(selectedTeamID.value, season.value);
        if ((name.value.trim() || null) !== franchiseStore.franchise?.name) await franchiseStore.rename(name.value);
        if (game.value !== franchiseStore.franchise?.game) await franchiseStore.setGame(game.value);
        emit('close');
    }
}
</script>

<template>
    <!-- Modal overlay -->
    <div class="fixed inset-0 bg-black/60 z-50 flex items-center justify-center">
        <!-- Modal panel -->
        <div class="bg-slate-900 rounded-xl w-[640px] max-h-[90vh] overflow-y-auto p-6 space-y-6">
            <!-- Header -->
            <div class="flex items-center justify-between">
                <h2 class="text-base font-semibold">Franchise Setup</h2>
                <button
                    class="text-slate-400 hover:text-slate-200 transition-colors"
                    @click="emit('close')"
                >✕</button>
            </div>
            <!-- Group 1: Team & Season -->
            <div>
                <h3 :class="formGroupHeader">Franchise</h3>
                <div class="grid grid-cols-2 gap-4">
                    <div class="col-span-2">
                        <label class="block text-xs text-slate-400 mb-1">Franchise name</label>
                        <input
                            v-model="name"
                            type="text"
                            :placeholder="franchiseStore.teams.find(t => t.id === selectedTeamID)?.name ?? 'Optional'"
                            :class="inputClass"
                        />
                    </div>
                    <div class="col-span-2">
                        <label class="block text-xs text-slate-400 mb-1">Game</label>
                        <select v-model.number="game" :class="inputClass">
                            <option v-for="g in GAMES" :key="g" :value="g">NHL {{ g }}</option>
                        </select>
                        <p class="mt-1 text-xs text-slate-500">Sets the minimum salary and buried AHL exemption to match that game.</p>
                    </div>
                    <div>
                        <label class="block text-xs text-slate-400 mb-1">Team</label>
                        <select v-model="selectedTeamID" :class="inputClass">
                            <option v-for="team in franchiseStore.teams" :key="team.id" :value="team.id">{{ team.name }}</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs text-slate-400 mb-1">Season</label>
                        <input
                            v-model.number="season"
                            type="number"
                            min="25"
                            step="1"
                            :class="inputClass"
                        />
                    </div>
                    <p v-if="seasonsAdvanced" class="col-span-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-200/90">
                        Advancing {{ seasonsAdvanced === 1 ? 'a season' : `${seasonsAdvanced} seasons` }} ages every player and counts
                        every contract down {{ seasonsAdvanced === 1 ? 'a year' : `${seasonsAdvanced} years` }}<template v-if="extensionsStarting">,
                        and starts {{ extensionsStarting }} agreed extension{{ extensionsStarting === 1 ? '' : 's' }}</template>.
                    </p>
                </div>
            </div>
            <!-- Footer buttons -->
            <div class="flex justify-end gap-3 mt-6 pt-4 border-t border-slate-700">
                <button
                    class="px-4 py-2 rounded-lg text-sm text-slate-400 hover:text-slate-200 transition-colors"
                    @click="emit('close')"
                >Cancel</button>
                <button
                    class="px-4 py-2 rounded-lg text-sm hover:bg-sky-500 font-medium transition-colors"
                    :style="{ backgroundColor: 'var(--team-primary)', color: 'var(--team-on-primary)' }"
                    @click="save"
                >Save</button>
            </div>
        </div>
    </div>
</template>

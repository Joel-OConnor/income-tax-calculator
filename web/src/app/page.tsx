import { Calculator } from "@/components/Calculator";
import { EmptyState } from "@/components/EmptyState";
import { suggestedPremium } from "@engine";
import { defaultBudget, defaultState } from "@/lib/profile";
import { loadSavedState } from "@/server/profile";
import { firstSync, getBundle, getCostOfLiving, getSyncStatus } from "@/server/sync";

export const dynamic = "force-dynamic";

export default async function Page() {
  // The first request waits for the startup sync so there is data to show.
  await firstSync();
  const status = getSyncStatus();
  const bundle = getBundle();
  if (!bundle) return <EmptyState status={status} />;

  const saved = loadSavedState();
  const col = getCostOfLiving();
  let state = saved && bundle.states[saved.profile.state] ? saved : defaultState;
  // A first visit starts from the typical worker's premium for the household's tier of coverage.
  if (state === defaultState && col) {
    const premium = suggestedPremium(state.profile, col);
    state = {
      ...state,
      profile: {
        ...state.profile,
        contributions: { ...state.profile.contributions, healthPremiums: { kind: "dollars", value: premium.annual } },
      },
    };
  }
  return (
    <Calculator
      initialBundle={bundle}
      initialStatus={status}
      initialState={{ ...state, budget: state.budget ?? defaultBudget, workZip: state.workZip ?? null }}
      initialCostOfLiving={col}
    />
  );
}

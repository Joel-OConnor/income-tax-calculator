"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  applyChange,
  calculate,
  estimateBudget,
  household,
  livingByState,
  marginalRate,
  prepaidFrom,
  RENTING,
  suggestedPremium,
} from "@engine";
import type { BudgetSettings, Bundle, CostOfLiving as Col, Profile, ZipPlace } from "@engine";
import type { SavedState } from "@/lib/profile";
import type { SyncStatus as Status } from "@/server/sync";
import { CostOfLiving } from "./CostOfLiving";
import type { ZipStatus } from "./CostOfLiving";
import { InputsPanel } from "./InputsPanel";
import { LivingMap } from "./LivingMap";
import { PayTable } from "./PayTable";
import { StateCompare } from "./StateCompare";
import { StateNotes } from "./StateNotes";
import { Summary } from "./Summary";
import { SyncStatus } from "./SyncStatus";
import { TaxBreakdown } from "./TaxBreakdown";
import { TaxCurve } from "./TaxCurve";
import { ZipLiving } from "./ZipLiving";

type PageState = SavedState & { budget: BudgetSettings; workZip: string | null };

interface Props {
  initialBundle: Bundle;
  initialStatus: Status;
  initialState: PageState;
  initialCostOfLiving: Col | null;
}

const LEVEL_LABEL = { basic: "Basic", moderate: "Moderate", comfortable: "Comfortable" } as const;
const NO_LOCAL: string[] = [];
const NO_ZIPS: Record<string, string> = {};

/** A ZIP code's rent, prices and local taxes, looked up on the server. */
function useZipPlace(zip: string | null): [ZipPlace | null, ZipStatus] {
  const [place, setPlace] = useState<ZipPlace | null>(null);
  const [status, setStatus] = useState<ZipStatus>(zip ? "loading" : "none");
  useEffect(() => {
    if (!zip) {
      setPlace(null);
      setStatus("none");
      return;
    }
    let cancelled = false;
    // The old ZIP's figures are not used while the new one loads.
    setPlace(null);
    setStatus("loading");
    fetch(`/api/zip/${zip}`)
      .then(async (r): Promise<[ZipPlace | null, ZipStatus]> => {
        if (r.ok) return [(await r.json()) as ZipPlace, "found"];
        return [null, r.status === 404 || r.status === 400 ? "missing" : "error"];
      })
      .catch((): [null, ZipStatus] => [null, "error"])
      .then(([found, next]) => {
        if (cancelled) return;
        setPlace(found);
        setStatus(next);
      });
    return () => {
      cancelled = true;
    };
  }, [zip]);
  return [place, status];
}

/**
 * The premium input follows the household's tier of coverage while it still holds the
 * suggested amount, so marrying or adding a child moves it from single to family coverage.
 */
function followPremium(previous: Profile, next: Profile, col: Col | null): Profile {
  const premium = next.contributions.healthPremiums;
  if (!col || premium.kind !== "dollars") return next;
  const before = suggestedPremium(previous, col);
  const after = suggestedPremium(next, col);
  if (before.annual === after.annual || premium.value !== before.annual) return next;
  return { ...next, contributions: { ...next.contributions, healthPremiums: { kind: "dollars", value: after.annual } } };
}

export function Calculator({ initialBundle, initialStatus, initialState, initialCostOfLiving }: Props) {
  const [bundle, setBundle] = useState(initialBundle);
  const [status, setStatus] = useState(initialStatus);
  const [col, setCol] = useState(initialCostOfLiving);
  const [state, setState] = useState(initialState);
  const { profile: saved, change, pinnedStates, budget: budgetSettings } = state;

  // Rent, prices, sales tax and local taxes for a ZIP code are looked up on the server, one ZIP at a time.
  const zip = budgetSettings.zip;
  const [place, zipStatus] = useZipPlace(zip);
  const workZip = state.workZip && state.workZip !== zip ? state.workZip : null;
  const [workPlace, workStatus] = useZipPlace(workZip);

  // A ZIP code in the state taxes are figured for brings its local income taxes along.
  const localKeys = useMemo(
    () => (place && place.state === saved.state ? place.localTaxes : NO_LOCAL),
    [place, saved.state],
  );
  // A work ZIP in the same state adds the taxes levied where you work. One in another
  // state is left out: the engine doesn't handle working across a state line.
  const workKeys = workPlace && workPlace.state === saved.state ? workPlace.localTaxes : undefined;
  const profile = useMemo(
    (): Profile => (workKeys ? { ...saved, workLocalTaxes: workKeys } : saved),
    [saved, workKeys],
  );

  // Everything is computed in the browser from the synced data, so results
  // update as the user types.
  const base = useMemo(() => calculate(profile, bundle, localKeys), [profile, bundle, localKeys]);
  const scenarioProfile = useMemo(() => applyChange(profile, change), [profile, change]);
  const scenario = useMemo(
    () => calculate(scenarioProfile, bundle, localKeys),
    [scenarioProfile, bundle, localKeys],
  );
  const baseMarginal = useMemo(() => marginalRate(profile, bundle, 100, localKeys), [profile, bundle, localKeys]);
  const hasChange = change.amount !== 0;

  const budget = useMemo(
    () => (col ? estimateBudget(profile, budgetSettings, col, place, prepaidFrom(base)) : null),
    [profile, budgetSettings, col, place, base],
  );
  // Every state's taxes and costs. Overrides and the ZIP code do not affect it,
  // so typing in the budget table does not rerun 51 tax calculations.
  const { level, bedrooms, custom, coverage, childcareNeeded } = budgetSettings;
  const living = useMemo(
    () =>
      col
        ? livingByState(
            profile,
            { level, bedrooms, custom, coverage, childcareNeeded, zip: null, overrides: {}, home: RENTING },
            bundle,
            col,
            localKeys,
          )
        : null,
    [profile, level, bedrooms, custom, coverage, childcareNeeded, bundle, col, localKeys],
  );
  const premium = useMemo(() => (col ? suggestedPremium(saved, col) : null), [saved, col]);
  const placeName = place && place.state === saved.state ? `${place.name ? `${place.name}, ` : ""}${place.state}` : null;
  const switchState = (code: string) =>
    setState((s) => ({ ...s, profile: { ...s.profile, state: code } }));

  // Remember the inputs between visits, saving shortly after the last edit.
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const timer = setTimeout(() => {
      void fetch("/api/profile", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(state),
      }).catch(() => {});
    }, 600);
    return () => clearTimeout(timer);
  }, [state]);

  return (
    <>
      <header className="topbar">
        <h1>Income Tax Calculator</h1>
        <SyncStatus
          status={status}
          taxYear={bundle.taxYear}
          onSynced={(next, nextBundle, nextCol) => {
            setStatus(next);
            if (nextBundle) setBundle(nextBundle);
            if (nextCol) setCol(nextCol);
          }}
        />
      </header>

      <div className="layout">
        <InputsPanel
          profile={saved}
          change={change}
          bundle={bundle}
          onProfile={(next) => setState((s) => ({ ...s, profile: followPremium(s.profile, next, col) }))}
          onChange={(next) => setState((s) => ({ ...s, change: next }))}
          premium={premium}
          householdSize={household(saved).size}
          zip={{
            value: zip,
            status: zipStatus,
            place,
            onChange: (next) => setState((s) => ({ ...s, budget: { ...s.budget, zip: next } })),
            onUseState: switchState,
          }}
          work={{
            value: state.workZip,
            sameAsHome: state.workZip !== null && state.workZip === zip,
            status: workStatus,
            place: workPlace,
            onChange: (next) => setState((s) => ({ ...s, workZip: next })),
          }}
          localTax={base.local}
        />

        <main className="results">
          <Summary
            base={base}
            scenario={scenario}
            baseMarginal={baseMarginal}
            hasChange={hasChange}
            where={placeName ?? base.state.name}
            hasZip={placeName !== null}
          />
          <PayTable
            base={base}
            scenario={scenario}
            profile={profile}
            scenarioProfile={scenarioProfile}
            hasChange={hasChange}
          />
          {col && budget ? (
            <CostOfLiving
              profile={profile}
              settings={budgetSettings}
              onSettings={(next) => setState((s) => ({ ...s, budget: next }))}
              budget={budget}
              takeHome={base.totals.takeHome / 12}
              place={place}
              zipStatus={zipStatus}
              col={col}
              onUseState={switchState}
              premium={premium}
            />
          ) : (
            <section className="card">
              <h2>What&apos;s left after living costs</h2>
              <p className="sub">
                No cost-of-living data is stored yet. Run <code>npm run build:data</code>, then Sync
                now.
              </p>
            </section>
          )}
          <TaxBreakdown base={base} scenario={scenario} hasChange={hasChange} />
          <TaxCurve
            profile={profile}
            bundle={bundle}
            base={base}
            scenario={scenario}
            hasChange={hasChange}
            local={localKeys}
          />
          <StateCompare
            profile={profile}
            bundle={bundle}
            local={localKeys}
            placeName={placeName}
            pinned={pinnedStates}
            onPinned={(codes) => setState((s) => ({ ...s, pinnedStates: codes }))}
            pinnedZips={state.pinnedZips ?? NO_ZIPS}
            onPinnedZips={(zips) => setState((s) => ({ ...s, pinnedZips: zips }))}
          />
          {living && (
            <LivingMap
              rows={living}
              home={profile.state}
              levelLabel={LEVEL_LABEL[level]}
              hasCustom={custom.some((c) => c.monthly > 0)}
              owns={budgetSettings.home.own}
              placeName={placeName}
              hasWork={workKeys !== undefined}
              onUseState={switchState}
            />
          )}
          {col && status.costOfLiving && (
            <ZipLiving
              profile={profile}
              settings={budgetSettings}
              bundle={bundle}
              col={col}
              zipsSha={status.costOfLiving.zipsSha}
              shapesSha={status.costOfLiving.shapesSha}
              homeZip={zipStatus === "found" ? zip : null}
              levelLabel={LEVEL_LABEL[level]}
              onUseZip={(nextZip, code) =>
                setState((s) => ({
                  ...s,
                  profile: { ...s.profile, state: code },
                  budget: { ...s.budget, zip: nextZip },
                }))
              }
            />
          )}
          <StateNotes
            state={bundle.states[profile.state]}
            taxYear={bundle.taxYear}
            local={base.local.items}
            hasZip={zip !== null}
            localNotes={bundle.localTaxes?.notes[profile.state] ?? []}
            zipState={place ? { code: place.state, name: bundle.states[place.state]?.name ?? place.state } : null}
          />
          <p className="foot">
            An estimate for {bundle.taxYear}, not tax advice. It covers wages and tips with the
            standard deduction (or itemized state and local tax when that is bigger), local income
            taxes for the ZIP codes you enter and state payroll programs. It leaves out other itemized
            deductions, investment income, self-employment and working in another state.
          </p>
        </main>
      </div>
    </>
  );
}

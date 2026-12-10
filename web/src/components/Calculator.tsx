"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  applyChange,
  calculate,
  estimateBudget,
  livingByState,
  marginalRate,
  prepaidFrom,
  RENTING,
} from "@engine";
import type { BudgetSettings, Bundle, CostOfLiving as Col, ZipPlace } from "@engine";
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

type PageState = SavedState & { budget: BudgetSettings };

interface Props {
  initialBundle: Bundle;
  initialStatus: Status;
  initialState: PageState;
  initialCostOfLiving: Col | null;
}

const LEVEL_LABEL = { basic: "Basic", moderate: "Moderate", comfortable: "Comfortable" } as const;
const NO_LOCAL: string[] = [];

export function Calculator({ initialBundle, initialStatus, initialState, initialCostOfLiving }: Props) {
  const [bundle, setBundle] = useState(initialBundle);
  const [status, setStatus] = useState(initialStatus);
  const [col, setCol] = useState(initialCostOfLiving);
  const [state, setState] = useState(initialState);
  const { profile, change, pinnedStates, budget: budgetSettings } = state;

  // Rent, prices, sales tax and local taxes for a ZIP code are looked up on the server, one ZIP at a time.
  const zip = budgetSettings.zip;
  const [place, setPlace] = useState<ZipPlace | null>(null);
  const [zipStatus, setZipStatus] = useState<ZipStatus>(zip ? "loading" : "none");
  useEffect(() => {
    if (!zip) {
      setPlace(null);
      setZipStatus("none");
      return;
    }
    let cancelled = false;
    // The old ZIP's rent is not used while the new one loads.
    setPlace(null);
    setZipStatus("loading");
    fetch(`/api/zip/${zip}`)
      .then(async (r): Promise<[ZipPlace | null, ZipStatus]> => {
        if (r.ok) return [(await r.json()) as ZipPlace, "found"];
        return [null, r.status === 404 || r.status === 400 ? "missing" : "error"];
      })
      .catch((): [null, ZipStatus] => [null, "error"])
      .then(([found, next]) => {
        if (cancelled) return;
        setPlace(found);
        setZipStatus(next);
      });
    return () => {
      cancelled = true;
    };
  }, [zip]);

  // A ZIP code in the state taxes are figured for brings its local income taxes along.
  const localKeys = useMemo(
    () => (place && place.state === profile.state ? place.localTaxes : NO_LOCAL),
    [place, profile.state],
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
  const { level, bedrooms, custom } = budgetSettings;
  const living = useMemo(
    () =>
      col
        ? livingByState(profile, { level, bedrooms, custom, zip: null, overrides: {}, home: RENTING }, bundle, col)
        : null,
    [profile, level, bedrooms, custom, bundle, col],
  );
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
          profile={profile}
          change={change}
          bundle={bundle}
          onProfile={(next) => setState((s) => ({ ...s, profile: next }))}
          onChange={(next) => setState((s) => ({ ...s, change: next }))}
        />

        <main className="results">
          <Summary base={base} scenario={scenario} baseMarginal={baseMarginal} hasChange={hasChange} />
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
            pinned={pinnedStates}
            onPinned={(codes) => setState((s) => ({ ...s, pinnedStates: codes }))}
          />
          {living && (
            <LivingMap
              rows={living}
              home={profile.state}
              levelLabel={LEVEL_LABEL[level]}
              hasCustom={custom.some((c) => c.monthly > 0)}
              owns={budgetSettings.home.own}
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
            localNotes={bundle.localTaxes?.notes[profile.state] ?? []}
            zipState={place ? { code: place.state, name: bundle.states[place.state]?.name ?? place.state } : null}
          />
          <p className="foot">
            An estimate for {bundle.taxYear}, not tax advice. It covers wage income taken with the
            standard deduction, plus the local income taxes of the ZIP code you enter, and leaves out
            itemized deductions, investment income and self-employment.
          </p>
        </main>
      </div>
    </>
  );
}

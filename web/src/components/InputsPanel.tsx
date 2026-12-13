"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { childAges } from "@engine";
import type { Amount, Breakdown, Bundle, FilingStatus, MatchTier, PayChange, Profile, Spouse, ZipPlace } from "@engine";
import { usd } from "@/lib/format";
import type { ZipStatus } from "./CostOfLiving";
import { AmountField, Checkbox, NumberField, Segmented, SelectField } from "./fields";

interface ZipInput {
  value: string | null;
  status: ZipStatus;
  place: ZipPlace | null;
  onChange: (zip: string | null) => void;
}

interface Props {
  profile: Profile;
  change: PayChange;
  bundle: Bundle;
  onProfile: (profile: Profile) => void;
  onChange: (change: PayChange) => void;
  /** The typical worker's premium for this household, or null without cost-of-living data. */
  premium: { annual: number; tier: "single" | "family"; year: number } | null;
  householdSize: number;
  /** Home ZIP code, shared with the budget. */
  zip: ZipInput & { onUseState: (code: string) => void };
  /** Work ZIP code, when it isn't home. */
  work: ZipInput & { sameAsHome: boolean };
  /** Local taxes in the calculation, to say what each ZIP brought in. */
  localTax: Breakdown["local"];
}

const FILING: { value: FilingStatus; label: string }[] = [
  { value: "single", label: "Single" },
  { value: "mfj", label: "Married filing jointly" },
  { value: "hoh", label: "Head of household" },
];

/** States where every county (or nearly every place) charges a local income tax. */
const UNIVERSAL_LOCAL: Record<string, string> = {
  MD: "Every Maryland county, and Baltimore City, charges a local income tax.",
  IN: "Every Indiana county charges a local income tax.",
};

/** A five-digit ZIP field that keeps what is typed and reports a full ZIP, or null. */
function ZipField(props: { label: string; value: string | null; onChange: (zip: string | null) => void; hint: ReactNode; placeholder?: string }) {
  const { label, value, onChange, hint, placeholder } = props;
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  return (
    <label className="field zip">
      <span>{label}</span>
      <div className="control">
        <input
          inputMode="numeric"
          autoComplete="postal-code"
          maxLength={5}
          placeholder={placeholder ?? "Optional"}
          value={text}
          onChange={(e) => {
            const next = e.target.value.replace(/\D/g, "").slice(0, 5);
            setText(next);
            // A part-typed ZIP counts as none rather than keeping the last one.
            if (next.length === 5) onChange(next);
            else if (value !== null) onChange(null);
          }}
        />
      </div>
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

const placeLabel = (p: ZipPlace) => `${p.name ? `${p.name}, ` : ""}${p.state}`;

export function InputsPanel(props: Props) {
  const { profile, change, bundle, onProfile, onChange, premium, householdSize, zip, work, localTax } = props;
  const { income, contributions: c, employer } = profile;
  const set = (patch: Partial<Profile>) => onProfile({ ...profile, ...patch });
  const setContribution = (patch: Partial<Profile["contributions"]>) =>
    set({ contributions: { ...c, ...patch } });
  const setEmployer = (patch: Partial<Profile["employer"]>) =>
    set({ employer: { ...employer, ...patch } });

  const states = Object.values(bundle.states)
    .map((s) => ({ value: s.jurisdiction, label: s.name }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const switchKind = (kind: "salary" | "hourly") => {
    if (kind === income.kind) return;
    if (kind === "hourly") {
      const annual = income.kind === "salary" ? income.annual : 0;
      set({
        income: {
          kind: "hourly",
          rate: Math.round((annual / 2080) * 100) / 100,
          hoursPerWeek: 40,
          weeksPerYear: 52,
          overtimeHoursPerWeek: 0,
        },
      });
    } else if (income.kind === "hourly") {
      const annual = income.rate * income.hoursPerWeek * income.weeksPerYear;
      set({ income: { kind: "salary", annual: Math.round(annual) } });
    }
  };

  // The form offers two match tiers, which covers nearly every employer formula.
  const tier = (i: number): MatchTier => employer.match[i] ?? { rate: 0, upToPercent: 0 };
  const setTier = (i: number, patch: Partial<MatchTier>) => {
    const tiers = [tier(0), tier(1)];
    tiers[i] = { ...tiers[i], ...patch };
    // Empty tiers stay in place so a half-filled row is not wiped mid-edit. They match nothing.
    setEmployer({ match: tiers });
  };

  // The spouse, with the defaults the engine uses, so the form can show every field.
  const spouse: Spouse = profile.spouse ?? { age: profile.age };
  const setSpouse = (patch: Partial<Spouse>) => set({ spouse: { ...spouse, ...patch } });
  const none: Amount = { kind: "dollars", value: 0 };
  const spouseHas401k = (s: Spouse) => (s.traditional401k?.value ?? 0) + (s.roth401k?.value ?? 0) > 0;
  const married = profile.filingStatus === "mfj";
  const oneEarner = married && !((profile.spouse?.wages ?? 0) > 0);

  const stateName = (code: string) => bundle.states[code]?.name ?? code;
  const names = (place: "home" | "work") =>
    localTax.items.filter((i) => i.place === place).map((i) => `${i.name} ${usd(i.tax)}`);
  let zipHint: ReactNode;
  if (zip.status === "loading") zipHint = "Looking up that ZIP code…";
  else if (zip.status === "missing") zipHint = `${zip.value} isn't in the data. Local tax and rent use none and the state average.`;
  else if (zip.status === "error") zipHint = `Couldn't look up ${zip.value}.`;
  else if (zip.place && zip.place.state !== profile.state) {
    zipHint = (
      <>
        {placeLabel(zip.place)} is in {stateName(zip.place.state)}, but taxes are figured for {stateName(profile.state)}, so its
        local tax isn't counted.{" "}
        <button type="button" className="linkbtn" onClick={() => zip.onUseState(zip.place!.state)}>
          Use {stateName(zip.place.state)}
        </button>
      </>
    );
  } else if (zip.place) {
    const home = names("home");
    zipHint = `${placeLabel(zip.place)}. ${home.length ? `Local tax: ${home.join(", ")}.` : "No local income tax here."} Also sets rent and prices below.`;
  } else zipHint = "For local income tax, rent and prices. Without one, no local income tax is counted.";

  let workHint: ReactNode = "Only if you work in a different city or county. Some places tax the people who work there.";
  if (work.sameAsHome) workHint = "Same as home.";
  else if (work.status === "loading") workHint = "Looking up that ZIP code…";
  else if (work.status === "missing") workHint = `${work.value} isn't in the data, so no work local tax is counted.`;
  else if (work.status === "error") workHint = `Couldn't look up ${work.value}.`;
  else if (work.place && work.place.state !== profile.state) {
    workHint = `${placeLabel(work.place)} is in ${stateName(work.place.state)}. Working in another state isn't handled, so this ZIP is ignored.`;
  } else if (work.place) {
    const at = names("work");
    const credited = localTax.items.filter((i) => i.credit > 0);
    workHint =
      `${placeLabel(work.place)}. ${at.length ? `Work local tax: ${at.join(", ")}.` : "No tax charged here on people who live elsewhere."}` +
      (credited.length ? ` Your home tax is reduced by ${usd(credited.reduce((a, i) => a + i.credit, 0))} for it.` : "");
  }
  const missingCounty =
    UNIVERSAL_LOCAL[profile.state] && !(zip.place && zip.place.state === profile.state) ? UNIVERSAL_LOCAL[profile.state] : null;

  return (
    <aside className="inputs" aria-label="Your details">
      <section className="card">
        <h2>Income</h2>
        <div className="fields">
          <Segmented
            label="Paid by"
            value={income.kind}
            options={[
              { value: "salary", label: "Salary" },
              { value: "hourly", label: "Hourly" },
            ]}
            onChange={switchKind}
          />
          {income.kind === "salary" ? (
            <NumberField
              label="Annual salary"
              before="$"
              value={income.annual}
              onChange={(annual) => set({ income: { ...income, annual } })}
            />
          ) : (
            <>
              <NumberField
                label="Hourly rate"
                before="$"
                after="an hour"
                value={income.rate}
                onChange={(rate) => set({ income: { ...income, rate } })}
              />
              <div className="row2">
                <NumberField
                  label="Hours a week"
                  value={income.hoursPerWeek}
                  onChange={(hoursPerWeek) =>
                    set({ income: { ...income, hoursPerWeek: Math.min(168, Math.max(1, hoursPerWeek)) } })
                  }
                />
                <NumberField
                  label="Weeks a year"
                  value={income.weeksPerYear}
                  onChange={(weeksPerYear) =>
                    set({ income: { ...income, weeksPerYear: Math.min(52, Math.max(1, weeksPerYear)) } })
                  }
                />
              </div>
              <NumberField
                label="Overtime hours a week"
                value={income.overtimeHoursPerWeek ?? 0}
                onChange={(overtimeHoursPerWeek) =>
                  set({ income: { ...income, overtimeHoursPerWeek: Math.min(128, overtimeHoursPerWeek) } })
                }
                hint="Paid at time and a half."
              />
            </>
          )}
          <NumberField
            label="Bonus and other taxable pay"
            before="$"
            after="a year"
            value={profile.bonus}
            onChange={(bonus) => set({ bonus })}
          />
          <NumberField
            label="Tips"
            before="$"
            after="a year"
            value={profile.tips ?? 0}
            onChange={(tips) => set({ tips })}
            hint="Tips in a job on the IRS list of tipped jobs. Taxed for Social Security and Medicare, partly deductible from federal income tax."
          />
        </div>
      </section>

      <section className="card">
        <h2>Compare with</h2>
        <div className="fields">
          <NumberField
            label="A raise or cut of"
            signed
            before={change.unit === "dollars" ? "$" : undefined}
            after={change.unit === "percent" ? "%" : change.per === "hour" ? "an hour" : "a year"}
            value={change.amount}
            onChange={(amount) => onChange({ ...change, amount })}
            hint="Use a negative number for a cut."
          />
          <div className="row2">
            <Segmented
              label="Measured in"
              value={change.unit}
              options={[
                { value: "percent", label: "%" },
                { value: "dollars", label: "$" },
              ]}
              onChange={(unit) => onChange({ ...change, unit })}
            />
            {change.unit === "dollars" && (
              <Segmented
                label="Per"
                value={change.per}
                options={[
                  { value: "year", label: "Year" },
                  { value: "hour", label: "Hour" },
                ]}
                onChange={(per) => onChange({ ...change, per })}
              />
            )}
          </div>
        </div>
      </section>

      <section className="card">
        <h2>You</h2>
        <div className="fields">
          <SelectField
            label="State"
            value={profile.state}
            options={states}
            onChange={(state) => set({ state })}
          />
          <ZipField label="Home ZIP code" value={zip.value} onChange={zip.onChange} hint={zipHint} />
          {missingCounty && (
            <p className="callout missing" role="status">
              {missingCounty} Enter your ZIP code to include it. Until then the totals leave it out.
            </p>
          )}
          <ZipField label="Work ZIP code (if different)" value={work.value} onChange={work.onChange} hint={workHint} />
          <SelectField
            label="Filing status"
            value={profile.filingStatus}
            options={FILING}
            onChange={(filingStatus) => set({ filingStatus })}
          />
          <div className="row2">
            <NumberField
              label="Age"
              value={profile.age}
              onChange={(age) => set({ age: Math.min(110, Math.max(14, Math.round(age))) })}
            />
            <NumberField
              label="Children under 17"
              value={profile.dependents.children}
              onChange={(n) => {
                const children = Math.min(20, Math.round(n));
                set({
                  dependents: {
                    ...profile.dependents,
                    children,
                    childAges: childAges({ ...profile, dependents: { ...profile.dependents, children } }),
                  },
                });
              }}
            />
          </div>
          {profile.dependents.children > 0 && (
            <div className="field">
              <span className="label">Each child's age at the end of the year</span>
              <div className="ages">
                {childAges(profile).map((age, i) => (
                  <NumberField
                    key={i}
                    label={`Child ${i + 1}`}
                    value={age}
                    onChange={(n) => {
                      const ages = childAges(profile);
                      ages[i] = Math.min(16, Math.max(0, Math.round(n)));
                      set({ dependents: { ...profile.dependents, childAges: ages } });
                    }}
                  />
                ))}
              </div>
              <span className="hint">Some states give more for younger children.</span>
            </div>
          )}
          <NumberField
            label="Other dependents"
            value={profile.dependents.other}
            onChange={(n) =>
              set({ dependents: { ...profile.dependents, other: Math.min(20, Math.round(n)) } })
            }
          />
        </div>
      </section>

      {married && (
        <section className="card">
          <h2>Spouse</h2>
          <div className="fields">
            <div className="row2">
              <NumberField
                label="Spouse's age"
                value={spouse.age}
                onChange={(age) => setSpouse({ age: Math.min(110, Math.max(14, Math.round(age))) })}
              />
              <NumberField
                label="Spouse's pay"
                before="$"
                after="a year"
                value={spouse.wages ?? 0}
                onChange={(wages) => setSpouse({ wages })}
              />
            </div>
            {oneEarner ? (
              <p className="hint">
                No spouse pay entered, so all pay above is treated as one earner&apos;s. Add your spouse&apos;s pay
                to apply Social Security, 401k and state program limits to each of you.
              </p>
            ) : (
              <p className="hint">Wages and bonus for the year. Percents below are of your spouse&apos;s pay.</p>
            )}
            <AmountField
              label="Spouse's traditional 401k"
              value={spouse.traditional401k ?? none}
              onChange={(traditional401k) => setSpouse({ traditional401k })}
              percentOf="of their pay"
            />
            <AmountField
              label="Spouse's Roth 401k"
              value={spouse.roth401k ?? none}
              onChange={(roth401k) => setSpouse({ roth401k })}
              percentOf="of their pay"
            />
            <AmountField
              label="Spouse's traditional IRA"
              value={spouse.traditionalIra ?? none}
              onChange={(traditionalIra) => setSpouse({ traditionalIra })}
              percentOf="of their pay"
            />
            <AmountField
              label="Spouse's Roth IRA"
              value={spouse.rothIra ?? none}
              onChange={(rothIra) => setSpouse({ rothIra })}
              percentOf="of their pay"
            />
            <Checkbox
              label="My spouse has a retirement plan at work"
              checked={spouse.coveredByWorkplacePlan ?? spouseHas401k(spouse)}
              onChange={(coveredByWorkplacePlan) => setSpouse({ coveredByWorkplacePlan })}
            />
          </div>
        </section>
      )}

      <section className="card">
        <h2>Retirement</h2>
        <div className="fields">
          <AmountField
            label="Traditional 401k"
            value={c.traditional401k}
            onChange={(traditional401k) => setContribution({ traditional401k })}
          />
          <AmountField
            label="Roth 401k"
            value={c.roth401k}
            onChange={(roth401k) => setContribution({ roth401k })}
          />
          <AmountField
            label="Traditional IRA"
            value={c.traditionalIra}
            onChange={(traditionalIra) => setContribution({ traditionalIra })}
          />
          <AmountField
            label="Roth IRA"
            value={c.rothIra}
            onChange={(rothIra) => setContribution({ rothIra })}
          />
          <Checkbox
            label="I have a retirement plan at work"
            checked={profile.coveredByWorkplacePlan}
            onChange={(coveredByWorkplacePlan) => set({ coveredByWorkplacePlan })}
          />
        </div>
      </section>

      <section className="card">
        <h2>Health and benefits</h2>
        <div className="fields">
          <AmountField
            label="Health insurance premiums"
            value={c.healthPremiums}
            onChange={(healthPremiums) => setContribution({ healthPremiums })}
            hint={
              premium
                ? `Taken from your pay. The average worker paid ${usd(premium.annual)} a year for ${premium.tier} coverage in ${premium.year} (KFF). Enter 0 if you buy your own plan.`
                : undefined
            }
          />
          {premium &&
            !(c.healthPremiums.kind === "dollars" && c.healthPremiums.value === premium.annual) && (
              <button
                type="button"
                className="linkbtn"
                style={{ justifySelf: "start" }}
                onClick={() => setContribution({ healthPremiums: { kind: "dollars", value: premium.annual } })}
              >
                Use the typical {premium.tier === "single" ? "single" : `family (${householdSize} people)`} amount, {usd(premium.annual)}
              </button>
            )}
          <SelectField
            label="HSA-eligible health plan"
            value={c.hsaCoverage}
            options={[
              { value: "none", label: "No" },
              { value: "self", label: "Yes, covering just me" },
              { value: "family", label: "Yes, covering my family" },
            ]}
            onChange={(hsaCoverage) => setContribution({ hsaCoverage })}
          />
          {c.hsaCoverage !== "none" && (
            <>
              <AmountField
                label="HSA contribution"
                value={c.hsa}
                onChange={(hsa) => setContribution({ hsa })}
              />
              <Checkbox
                label="HSA money comes out of my paycheck"
                checked={c.hsaViaPayroll}
                onChange={(hsaViaPayroll) => setContribution({ hsaViaPayroll })}
              />
            </>
          )}
          <AmountField label="Health FSA" value={c.fsa} onChange={(fsa) => setContribution({ fsa })} />
          <AmountField
            label="Commuter benefits"
            value={c.commuter}
            onChange={(commuter) => setContribution({ commuter })}
          />
        </div>
      </section>

      <section className="card">
        <h2>From your employer</h2>
        <div className="fields">
          <div className="row2">
            <NumberField
              label="401k match"
              after="%"
              value={Math.round(tier(0).rate * 100)}
              onChange={(n) => setTier(0, { rate: n / 100 })}
            />
            <NumberField
              label="Of the first"
              after="% of pay"
              value={tier(0).upToPercent}
              onChange={(n) => setTier(0, { upToPercent: Math.min(100, n) })}
            />
          </div>
          <div className="row2">
            <NumberField
              label="Then match"
              after="%"
              value={Math.round(tier(1).rate * 100)}
              onChange={(n) => setTier(1, { rate: n / 100 })}
            />
            <NumberField
              label="Up to"
              after="% of pay"
              value={tier(1).upToPercent}
              onChange={(n) => setTier(1, { upToPercent: Math.min(100, n) })}
            />
          </div>
          {c.hsaCoverage !== "none" && (
            <NumberField
              label="Employer HSA contribution"
              before="$"
              after="a year"
              value={employer.hsa}
              onChange={(hsa) => setEmployer({ hsa })}
            />
          )}
          <NumberField
            label="Other employer-paid compensation"
            before="$"
            after="a year"
            value={employer.other}
            onChange={(other) => setEmployer({ other })}
            hint="Counts toward total compensation only."
          />
        </div>
      </section>
    </aside>
  );
}

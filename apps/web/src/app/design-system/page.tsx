import Image from "next/image";
import { Shell, SectionHead } from "@/components/ds/shell";
import { ToastPlayground } from "@/components/ds/toast-playground";
import { Dashboard } from "@/components/ds/dashboard";
import { TripsTable } from "@/components/ds/trips-table";
import { Reveal } from "@/components/ds/primitives";
import {
  ButtonsSection, ColourSection, FormsSection, MotionSection, OverlaysSection, ShapeSection, StatesSection, StatusSection, TypeSection,
} from "@/components/ds/sections";

export default function DesignSystemPage() {
  return (
    <Shell>
      <section className="ds-hero" aria-labelledby="ds-title">
        <div className="ds-hero-copy">
          <div>
            <p className="ds-eyebrow">SMS Logistics · Fleet Management</p>
            <h1 id="ds-title" className="ds-h1">The fleet design system</h1>
            <p className="ds-lede">
              Every screen of the fleet app, built from one set of tokens and components: warm grey ground, white cards,
              orange only where the data is. Everything on this page works, so try it.
            </p>
          </div>
          <div style={{ display: "grid", gap: 28 }}>
            <div className="ds-hero-actions">
              <a href="#dashboard" className="ds-btn ds-btn--primary">Open the dashboard</a>
              <a href="#forms" className="ds-btn ds-btn--secondary">Forms and fields</a>
            </div>
            <dl className="ds-hero-facts">
              <div><dt>Typeface</dt><dd>Urbanist</dd></div>
              <div><dt>Brand orange</dt><dd className="ds-num">#E8692E</dd></div>
              <div><dt>Control height</dt><dd className="ds-num">48 px</dd></div>
              <div><dt>Card radius</dt><dd className="ds-num">32 px</dd></div>
            </dl>
          </div>
        </div>
        <figure className="ds-hero-visual">
          <Image src="/design-system/truck-highway.jpg" alt="A tanker truck on a hill highway" fill loading="eager" fetchPriority="high" sizes="(max-width: 1180px) 100vw, 45vw" />
          <figcaption className="ds-hero-float">
            <span className="ds-pill ds-pill--live" style={{ justifySelf: "start" }}><i aria-hidden="true" />Live · TN36BX4172</span>
          </figcaption>
        </figure>
      </section>

      <section id="dashboard" className="ds-section">
        <SectionHead title="Fleet dashboard" lede="The approved overview, live: hover the trips line, switch the tracked truck, open a board row and pay the advance." />
        <Reveal><Dashboard /></Reveal>
      </section>

      <section id="trips" className="ds-section">
        <SectionHead title="Trips table" lede="Search with /, filter by status, lane, owner, date and advance, sort any figure, pick columns, select rows for bulk actions, open a row for detail." />
        <Reveal><TripsTable /></Reveal>
      </section>

      <section id="buttons" className="ds-section">
        <SectionHead title="Buttons" lede="Fully round, flat, one fill each. Ink is the main action; orange is kept for money moving." />
        <Reveal><ButtonsSection /></Reveal>
      </section>

      <section id="status" className="ds-section">
        <SectionHead title="Status and tabs" lede="One pill per status across board, trips and finance, so a colour always means the same thing." />
        <Reveal><StatusSection /></Reveal>
      </section>

      <section id="forms" className="ds-section">
        <SectionHead title="Forms" lede="Labels above, limits beside the field, errors only after the first try to submit." />
        <Reveal><FormsSection /></Reveal>
      </section>

      <section id="overlays" className="ds-section">
        <SectionHead title="Overlays" lede="Popover for a look, dialog for a decision, sheet for detail beside the list, toast to confirm with an undo." />
        <Reveal><OverlaysSection /></Reveal>
      </section>

      <section id="toasts" className="ds-section">
        <SectionHead title="Toasts" lede="One at a time, the rest wait in turn behind View all; a failure stays until closed. Ink on a light page, paper on a dark one. Pick where they land and send each kind." />
        <Reveal><ToastPlayground /></Reveal>
      </section>

      <section id="states" className="ds-section">
        <SectionHead title="States" lede="Loading keeps the shape of what is coming; empty and offline say what happens next." />
        <Reveal><StatesSection /></Reveal>
      </section>

      <section id="colour" className="ds-section">
        <SectionHead title="Colour" lede="A warm grey ground, white cards, a cooler grey for tiles. Orange marks data and the active place, never chrome." />
        <Reveal><ColourSection /></Reveal>
      </section>

      <section id="type" className="ds-section">
        <SectionHead title="Type" lede="Large light figures, small grey labels, little in between." />
        <Reveal><TypeSection /></Reveal>
      </section>

      <section id="shape" className="ds-section">
        <SectionHead title="Shape and space" lede="Soft, large radii on containers; fully round controls; a 4 px spacing base." />
        <Reveal><ShapeSection /></Reveal>
      </section>

      <section id="motion" className="ds-section">
        <SectionHead title="Motion" lede="Motion answers an action: one curve, three durations, and none of it when the system asks for reduced motion." />
        <Reveal><MotionSection /></Reveal>
      </section>

      <footer className="ds-foot">
        <p><strong>Sample data for design review.</strong> Every registration, name, lane figure and amount on this page is illustrative, not live SMS Logistics data.</p>
        <p>
          Truck photo: “Tank truck on Phuentsholing-Thimphu highway, Bhutan” by Bernard Gagnon,{" "}
          <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>, via{" "}
          <a href="https://commons.wikimedia.org/wiki/File:Tank_truck_on_Phuentsholing-Thimphu_highway,_Bhutan.jpg">Wikimedia Commons</a>.
        </p>
      </footer>
    </Shell>
  );
}

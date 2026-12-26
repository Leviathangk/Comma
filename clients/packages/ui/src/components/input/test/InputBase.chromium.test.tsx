import "@comma/ui/styles.css";
import { cleanup, render } from "@comma/test-utils/render";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { EyeIcon, SearchIcon } from "../../icons";
import { menuFilterFieldClasses } from "../../menu/styles";
import { InputField } from "../InputField";

afterEach(cleanup);

function SecretDemo() {
  const [shown, setShown] = useState(false);
  return (
    <InputField
      aria-label="API token"
      defaultValue="sk_test_1234567890abcdefghijklmnop"
      fieldSize="sm"
      trailingIcon={
        <button
          aria-label="Show value"
          aria-pressed={shown}
          className="pointer-events-auto grid place-items-center"
          onClick={() => setShown((prev) => !prev)}
          type="button"
        >
          <EyeIcon aria-hidden="true" className="size-4" />
        </button>
      }
      type={shown ? "text" : "password"}
    />
  );
}

describe("InputBase browser geometry", () => {
  it("renders sm (28px/r6/14px icon/pl=30px) and md (32px/r8/16px icon/pl=36px)", async () => {
    await page.viewport(800, 480);
    render(
      <div className="flex flex-col gap-4 p-4">
        <InputField
          aria-label="Compact field"
          defaultValue="appstoreconnect.apple.com"
          fieldSize="sm"
          leadingIcon={<SearchIcon />}
        />
        <InputField
          aria-label="Standard field"
          defaultValue="workspace.comma.surf"
          fieldSize="md"
          leadingIcon={<SearchIcon />}
        />
      </div>
    );

    const smInput = page.getByRole("textbox", { name: "Compact field" }).element();
    const smGroup = smInput.parentElement!;
    const smIcon = smGroup.querySelector<HTMLElement>(".comma-icon-slot")!;
    expect(smGroup.getBoundingClientRect().height).toBeCloseTo(28, 1);
    expect(
      Number.parseFloat(getComputedStyle(smGroup).borderTopLeftRadius)
    ).toBeCloseTo(6, 1);
    expect(smIcon.getBoundingClientRect().width).toBeCloseTo(14, 1);
    expect(smIcon.getBoundingClientRect().height).toBeCloseTo(14, 1);
    expect(Number.parseFloat(getComputedStyle(smInput).paddingLeft)).toBeCloseTo(30, 1);

    const mdInput = page.getByRole("textbox", { name: "Standard field" }).element();
    const mdGroup = mdInput.parentElement!;
    const mdIcon = mdGroup.querySelector<HTMLElement>(".comma-icon-slot")!;
    expect(mdGroup.getBoundingClientRect().height).toBeCloseTo(32, 1);
    expect(
      Number.parseFloat(getComputedStyle(mdGroup).borderTopLeftRadius)
    ).toBeCloseTo(8, 1);
    expect(mdIcon.getBoundingClientRect().width).toBeCloseTo(16, 1);
    expect(mdIcon.getBoundingClientRect().height).toBeCloseTo(16, 1);
    expect(Number.parseFloat(getComputedStyle(mdInput).paddingLeft)).toBeCloseTo(36, 1);
  });

  it("vertically centers trailing button without overlapping input text area", async () => {
    await page.viewport(800, 480);
    render(
      <div className="p-4">
        <SecretDemo />
      </div>
    );

    const input = page.getByLabelText("API token").element() as HTMLInputElement;
    const group = input.parentElement!;
    const toggle = page.getByRole("button", { name: "Show value" }).element();

    const groupRect = group.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    const toggleRect = toggle.getBoundingClientRect();
    const paddingRight = Number.parseFloat(getComputedStyle(input).paddingRight);

    const groupCenterY = groupRect.top + groupRect.height / 2;
    const toggleCenterY = toggleRect.top + toggleRect.height / 2;
    expect(Math.abs(toggleCenterY - groupCenterY)).toBeLessThanOrEqual(1.5);
    expect(toggleRect.left).toBeGreaterThanOrEqual(inputRect.right - paddingRight);
    expect(toggleRect.right).toBeLessThanOrEqual(groupRect.right);

    await userEvent.click(toggle);
    expect(input.type).toBe("text");
  });

  it("keeps readOnly field readable and rejects typing", async () => {
    await page.viewport(800, 480);
    render(
      <div className="p-4">
        <InputField
          aria-label="Readonly address"
          fieldSize="sm"
          readOnly
          value="appstoreconnect.apple.com"
        />
      </div>
    );

    const input = page.getByRole("textbox", { name: "Readonly address" });
    await expect.element(input).toHaveValue("appstoreconnect.apple.com");
    await userEvent.click(input);
    await userEvent.keyboard("extra");
    await expect.element(input).toHaveValue("appstoreconnect.apple.com");
  });

  it("preserves 36px height, 0px radius, 12px inset, and 16px/36px icon metrics for flat menu filter fields", async () => {
    await page.viewport(800, 480);
    render(
      <div className="flex flex-col gap-4 p-4">
        <InputField
          aria-label="Plain filter"
          fieldSize="sm"
          flat
          placeholder="Filter…"
          wrapperClassName={menuFilterFieldClasses}
        />
        <InputField
          aria-label="Icon filter"
          fieldSize="sm"
          flat
          leadingIcon={<SearchIcon />}
          placeholder="Search…"
          trailingIcon={
            <button aria-label="Clear" className="pointer-events-auto" type="button">
              ×
            </button>
          }
          wrapperClassName={menuFilterFieldClasses}
        />
      </div>
    );

    const plainInput = page.getByRole("textbox", { name: "Plain filter" }).element();
    const plainGroup = plainInput.parentElement!;
    expect(plainInput.getBoundingClientRect().height).toBeCloseTo(36, 1);
    expect(plainGroup.getBoundingClientRect().height).toBeGreaterThanOrEqual(36);
    expect(plainGroup.getBoundingClientRect().height).toBeLessThanOrEqual(37);
    expect(
      Number.parseFloat(getComputedStyle(plainGroup).borderTopLeftRadius)
    ).toBeCloseTo(0, 1);
    expect(Number.parseFloat(getComputedStyle(plainInput).paddingLeft)).toBeCloseTo(
      12,
      1
    );

    const iconInput = page.getByRole("textbox", { name: "Icon filter" }).element();
    const iconGroup = iconInput.parentElement!;
    const leadingSlot = iconGroup.querySelector<HTMLElement>(".comma-icon-slot")!;
    const iconGroupRect = iconGroup.getBoundingClientRect();
    const leadingRect = leadingSlot.getBoundingClientRect();

    expect(iconInput.getBoundingClientRect().height).toBeCloseTo(36, 1);
    expect(iconGroupRect.height).toBeGreaterThanOrEqual(36);
    expect(iconGroupRect.height).toBeLessThanOrEqual(37);
    expect(
      Number.parseFloat(getComputedStyle(iconGroup).borderTopLeftRadius)
    ).toBeCloseTo(0, 1);
    expect(leadingRect.width).toBeCloseTo(16, 1);
    expect(leadingRect.height).toBeCloseTo(16, 1);
    expect(leadingRect.left - iconGroupRect.left).toBeCloseTo(12, 1);
    expect(Number.parseFloat(getComputedStyle(iconInput).paddingLeft)).toBeCloseTo(
      36,
      1
    );
    expect(Number.parseFloat(getComputedStyle(iconInput).paddingRight)).toBeCloseTo(
      36,
      1
    );
  });
});

"""Pytest + Playwright suite for Q3: 3-Level Shadow DOM & Accessibility Tree.

Explicitly separates four distinct accessibility/locator layers:
  1. Playwright role-based locators (`get_by_role`) — selector engine over DOM/shadow roots.
  2. Playwright web ARIA snapshot (`locator.aria_snapshot()`) — Playwright 1.49+ YAML tree.
  3. Chromium CDP AXTree (`Accessibility.getFullAXTree`) — Blink renderer AX nodes (Chromium only).
  4. OS Accessibility Tree (UIA / NSAccessibility / AT-SPI) — NOT directly exposed by Playwright Python.

Run locally:
    pytest -v
"""

from __future__ import annotations

from pathlib import Path
from importlib.metadata import PackageNotFoundError, version
from playwright.sync_api import Page, expect

DEMO_HTML = Path(__file__).resolve().parent.parent / "app" / "shadow_demo.html"
DEMO_URL = DEMO_HTML.as_uri()


def _detect_playwright_a11y_capabilities(page: Page) -> dict:
    """Detect the exact accessibility APIs supported by the installed Playwright version."""
    try:
        pw_version = version("playwright")
    except PackageNotFoundError:
        pw_version = "unknown"

    body_locator = page.locator("body")
    has_aria_snapshot = callable(getattr(body_locator, "aria_snapshot", None))
    legacy_a11y = getattr(page, "accessibility", None)
    has_legacy_snapshot = callable(getattr(legacy_a11y, "snapshot", None))
    browser_name = page.context.browser.browser_type.name if page.context.browser else "unknown"

    return {
        "playwright_version": pw_version,
        "browser": browser_name,
        "supports_aria_snapshot": has_aria_snapshot,
        "supports_legacy_page_accessibility_snapshot": has_legacy_snapshot,
        "supports_cdp_ax_tree": browser_name == "chromium",
    }


def test_three_level_nested_open_shadow_dom_depth(page: Page) -> None:
    """Verify exact 3-level nested open Shadow DOM hierarchy."""
    page.goto(DEMO_URL)
    depth_info = page.evaluate(
        """() => {
            const level1 = document.querySelector('app-shell');
            const root1 = level1 ? level1.shadowRoot : null;
            const level2 = root1 ? root1.querySelector('security-panel') : null;
            const root2 = level2 ? level2.shadowRoot : null;
            const level3 = root2 ? root2.querySelector('action-controls') : null;
            const root3 = level3 ? level3.shadowRoot : null;
            const btn = root3 ? root3.getElementById('approve-btn') : null;
            return {
                level1Open: root1 !== null,
                level2Open: root2 !== null,
                level3Open: root3 !== null,
                buttonReachedAtLevel3: btn !== null && btn.textContent.trim() === 'Approve Release',
            };
        }"""
    )
    assert depth_info == {
        "level1Open": True,
        "level2Open": True,
        "level3Open": True,
        "buttonReachedAtLevel3": True,
    }


def test_role_locator_pierces_nested_open_shadow_dom(page: Page) -> None:
    """Layer 1: Playwright role-based locator (NOT an OS accessibility tree query)."""
    page.goto(DEMO_URL)
    approve_btn = page.get_by_role("button", name="Approve Release")
    expect(approve_btn).to_be_visible()
    expect(approve_btn).to_have_attribute("aria-pressed", "false")

    approve_btn.click()
    expect(approve_btn).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_role("status").first).to_contain_text("Release approved")


def test_reset_state_restores_initial_accessible_state(page: Page) -> None:
    """Verify Reset State restores aria-pressed and status using role locators only."""
    page.goto(DEMO_URL)
    approve_btn = page.get_by_role("button", name="Approve Release")
    reset_btn = page.get_by_role("button", name="Reset State")
    status_region = page.get_by_role("status").first

    approve_btn.click()
    expect(approve_btn).to_have_attribute("aria-pressed", "true")
    expect(status_region).to_contain_text("Release approved")

    reset_btn.click()
    expect(approve_btn).to_have_attribute("aria-pressed", "false")
    expect(status_region).to_contain_text("Awaiting review")


def test_locators_survive_mutating_css_classes_without_fixed_sleep(page: Page) -> None:
    """Condition-based wait (no wait_for_timeout) proving class rotation resilience."""
    page.goto(DEMO_URL)

    verify_btn = page.get_by_role("button", name="Verify Checksum")
    first_class = verify_btn.get_attribute("class")
    assert first_class is not None and first_class.startswith("dyn_sec_")

    # Wait on actual DOM condition instead of a fixed sleep.
    page.wait_for_function(
        """(initialClass) => {
            const shell = document.querySelector('app-shell');
            const panel = shell && shell.shadowRoot && shell.shadowRoot.querySelector('security-panel');
            const controls = panel && panel.shadowRoot && panel.shadowRoot.querySelector('action-controls');
            const btn = controls && controls.shadowRoot && controls.shadowRoot.getElementById('verify-btn');
            return btn !== null && btn.className !== initialClass;
        }""",
        arg=first_class,
        timeout=5000,
    )
    second_class = verify_btn.get_attribute("class")
    assert second_class != first_class

    verify_btn.click()
    expect(page.get_by_role("status").first).to_contain_text("Checksum verified")


def test_aria_expanded_toggle_in_nested_shadow_dom(page: Page) -> None:
    page.goto(DEMO_URL)
    toggle = page.get_by_role("button", name="Collapse Details")
    expect(toggle).to_have_attribute("aria-expanded", "true")

    toggle.click()
    expect(page.get_by_role("button", name="Expand Details")).to_have_attribute(
        "aria-expanded", "false"
    )
    expect(page.get_by_role("button", name="Approve Release")).to_be_hidden()


def test_closed_shadow_dom_boundary_is_inaccessible_to_page_js(page: Page) -> None:
    """Explicitly distinguish open vs closed Shadow DOM limitations."""
    page.goto(DEMO_URL)
    result = page.evaluate(
        """() => {
            const shell = document.querySelector('app-shell');
            const panel = shell.shadowRoot.querySelector('security-panel');
            const vault = panel.shadowRoot.querySelector('sealed-vault');
            return {
                openShellAccessible: shell.shadowRoot !== null,
                openPanelAccessible: panel.shadowRoot !== null,
                closedVaultShadowRootIsNull: vault.shadowRoot === null,
                closedButtonFoundByQuerySelector: vault.querySelector('#vault-btn') === null,
            };
        }"""
    )
    assert result["openShellAccessible"] is True
    assert result["openPanelAccessible"] is True
    assert result["closedVaultShadowRootIsNull"] is True
    assert result["closedButtonFoundByQuerySelector"] is True


def test_closed_shadow_dom_exposes_supported_region_and_button_via_chromium_ax(page: Page) -> None:
    """Verify closed-shadow UI metadata is observable through Chromium AX only."""
    page.goto(DEMO_URL)
    caps = _detect_playwright_a11y_capabilities(page)
    assert caps["supports_cdp_ax_tree"] is True

    cdp = page.context.new_cdp_session(page)
    ax_response = cdp.send("Accessibility.getFullAXTree")
    nodes = ax_response.get("nodes", [])
    role_names = {
        (node.get("role", {}).get("value", ""), node.get("name", {}).get("value", ""))
        for node in nodes
    }

    assert ("region", "Sealed vault boundary") in role_names
    assert ("button", "Reveal vault notice") in role_names


def test_closed_shadow_dom_host_is_not_added_to_page_dom_query(page: Page) -> None:
    """Verify ordinary Playwright DOM locators stop at the closed root."""
    page.goto(DEMO_URL)
    vault_host = page.locator("sealed-vault")
    expect(vault_host).to_have_count(1)
    assert vault_host.evaluate("(host) => host.shadowRoot") is None
    assert vault_host.locator("#vault-btn").count() == 0


def test_supported_accessibility_tree_api_inspection(page: Page) -> None:
    """Layers 2 & 3: Feature-detect Playwright's actual supported accessibility API."""
    page.goto(DEMO_URL)
    caps = _detect_playwright_a11y_capabilities(page)
    assert caps["supports_aria_snapshot"] or caps["supports_legacy_page_accessibility_snapshot"] or caps["supports_cdp_ax_tree"]

    # Layer 2: Modern Playwright web ARIA YAML snapshot (1.49+)
    if caps["supports_aria_snapshot"]:
        yaml_tree = page.locator("app-shell").aria_snapshot()
        assert "button \"Approve Release\"" in yaml_tree
        assert "button \"Verify Checksum\"" in yaml_tree
        assert "region \"Security approval panel\"" in yaml_tree

    # Layer 3: Chromium CDP Blink AXTree (real renderer accessibility nodes)
    if caps["supports_cdp_ax_tree"]:
        cdp = page.context.new_cdp_session(page)
        ax_response = cdp.send("Accessibility.getFullAXTree")
        nodes = ax_response.get("nodes", [])
        role_names = {
            (n.get("role", {}).get("value", ""), n.get("name", {}).get("value", ""))
            for n in nodes
        }
        assert ("button", "Approve Release") in role_names
        assert ("region", "Security approval panel") in role_names

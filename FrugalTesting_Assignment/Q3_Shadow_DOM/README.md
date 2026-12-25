# Q3: Shadow DOM and Accessibility Tree Testing

A local HTML + Web Components demonstration featuring **nested custom elements**, **open Shadow DOM**, a **closed Shadow DOM boundary**, **continuously mutating CSS class names**, and **semantic ARIA controls** tested via Playwright role-based locators.

## Component Hierarchy

```text
<app-shell>                         (open Shadow DOM, role="application")
  └── <security-panel>              (open Shadow DOM, role="region", aria-expanded toggle)
        ├── <action-controls>       (open Shadow DOM, mutating CSS classes every 1.2s)
        │     ├── button "Approve Release"  (aria-pressed)
        │     ├── button "Verify Checksum"
        │     └── button "Reset State"
        └── <sealed-vault>          (CLOSED Shadow DOM — el.shadowRoot === null)
              └── button "Reveal vault notice"
```

## Why Closed Shadow DOM Cannot Be Reliably Pierced by Ordinary Page JS

When a custom element calls `this.attachShadow({ mode: "closed" })`, the browser's DOM specification intentionally withholds the internal shadow root reference:

- `element.shadowRoot` always returns **`null`**.
- `document.querySelector(...)` and `element.querySelector(...)` stop at the shadow boundary.
- Monkey-patching `Element.prototype.attachShadow` before page scripts run is fragile, breaks under CSP/isolated worlds, and violates browser encapsulation guarantees.

### Recommended Accessibility-First Testing Strategy

1. Query interactive elements using **ARIA roles and accessible names** (`page.get_by_role("button", name="Approve Release")`), which stay immune to CSS class rotation and open Shadow DOM nesting.
2. Verify **semantic state transitions** (`aria-pressed`, `aria-expanded`, `role="status"` live announcements).
3. Treat **closed Shadow DOM** as a black-box boundary: validate via keyboard navigation, public custom events (`bubbles: true, composed: true`), or ask the app team to use `mode: "open"` for non-security components.
4. Use `prompts/accessibility_prompt.md` to guide AI testing assistants toward auditable, structured accessibility-tree reasoning without hidden chain-of-thought.

## Execution Commands

```bash
cd FrugalTesting_Assignment/Q3_Shadow_DOM
pip install pytest playwright
playwright install chromium
pytest -v
```

### Quick Browser Inspection Without Python
Open `app/shadow_demo.html` directly in Chrome/Edge or preview it live in the **Q3 Shadow DOM Lab** tab of the web workbench.

## Expected vs. Actual Results

- **Verified locally (`pytest -v`):** **9 tests** pass in `tests/test_shadow_dom.py`:
  1. `test_three_level_nested_open_shadow_dom_depth`
  2. `test_role_locator_pierces_nested_open_shadow_dom`
  3. `test_reset_state_restores_initial_accessible_state`
  4. `test_locators_survive_mutating_css_classes_without_fixed_sleep`
  5. `test_aria_expanded_toggle_in_nested_shadow_dom`
  6. `test_closed_shadow_dom_boundary_is_inaccessible_to_page_js`
  7. `test_closed_shadow_dom_exposes_supported_region_and_button_via_chromium_ax`
  8. `test_closed_shadow_dom_host_is_not_added_to_page_dom_query`
  9. `test_supported_accessibility_tree_api_inspection`
- Chromium CDP validates renderer accessibility metadata and Playwright role/ARIA behavior.
- Closed Shadow DOM internals remain inaccessible to ordinary page JavaScript and Playwright role locators; OS-level UIA, NSAccessibility, and AT-SPI verification remains untested.

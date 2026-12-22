(() => {
  // dom_tree.js
  function domTree({ viewportExpansion }) {
    let highlightIndex = 0;
    const unreadFrames = [];
    const extraData = /* @__PURE__ */ new WeakMap();
    function addExtraData(element, data) {
      if (!element || element.nodeType !== Node.ELEMENT_NODE) return;
      extraData.set(element, { ...extraData.get(element), ...data });
    }
    const DOM_CACHE = {
      boundingRects: /* @__PURE__ */ new WeakMap(),
      clientRects: /* @__PURE__ */ new WeakMap(),
      computedStyles: /* @__PURE__ */ new WeakMap(),
      clearCache: () => {
        DOM_CACHE.boundingRects = /* @__PURE__ */ new WeakMap();
        DOM_CACHE.clientRects = /* @__PURE__ */ new WeakMap();
        DOM_CACHE.computedStyles = /* @__PURE__ */ new WeakMap();
      }
    };
    function getCachedBoundingRect(element) {
      if (!element) return null;
      if (DOM_CACHE.boundingRects.has(element)) {
        return DOM_CACHE.boundingRects.get(element);
      }
      const rect = element.getBoundingClientRect();
      if (rect) {
        DOM_CACHE.boundingRects.set(element, rect);
      }
      return rect;
    }
    function getCachedComputedStyle(element) {
      if (!element) return null;
      if (DOM_CACHE.computedStyles.has(element)) {
        return DOM_CACHE.computedStyles.get(element);
      }
      const style = window.getComputedStyle(element);
      if (style) {
        DOM_CACHE.computedStyles.set(element, style);
      }
      return style;
    }
    function getCachedClientRects(element) {
      if (!element) return null;
      if (DOM_CACHE.clientRects.has(element)) {
        return DOM_CACHE.clientRects.get(element);
      }
      const rects = element.getClientRects();
      if (rects) {
        DOM_CACHE.clientRects.set(element, rects);
      }
      return rects;
    }
    const DOM_HASH_MAP = {};
    const ID = { current: 0 };
    function isScrollableElement(element) {
      if (!element || element.nodeType !== Node.ELEMENT_NODE) {
        return null;
      }
      const style = getCachedComputedStyle(element);
      if (!style) return null;
      const display = style.display;
      if (display === "inline" || display === "inline-block") {
        return null;
      }
      const overflowX = style.overflowX;
      const overflowY = style.overflowY;
      const hasScrollbarSignal = style.scrollbarWidth && style.scrollbarWidth !== "auto" || style.scrollbarGutter && style.scrollbarGutter !== "auto";
      const scrollableX = overflowX === "auto" || overflowX === "scroll";
      const scrollableY = overflowY === "auto" || overflowY === "scroll";
      if (!scrollableX && !scrollableY && !hasScrollbarSignal) {
        return null;
      }
      const scrollWidth = element.scrollWidth - element.clientWidth;
      const scrollHeight = element.scrollHeight - element.clientHeight;
      const threshold = 4;
      if (scrollWidth < threshold && scrollHeight < threshold) {
        return null;
      }
      if (!scrollableY && !hasScrollbarSignal && scrollWidth < threshold) {
        return null;
      }
      if (!scrollableX && !hasScrollbarSignal && scrollHeight < threshold) {
        return null;
      }
      const distanceToTop = element.scrollTop;
      const distanceToLeft = element.scrollLeft;
      const distanceToRight = element.scrollWidth - element.clientWidth - element.scrollLeft;
      const distanceToBottom = element.scrollHeight - element.clientHeight - element.scrollTop;
      const scrollData = {
        top: distanceToTop,
        right: distanceToRight,
        bottom: distanceToBottom,
        left: distanceToLeft
      };
      addExtraData(element, {
        scrollable: true,
        scrollData
      });
      return scrollData;
    }
    function isTextNodeVisible(textNode) {
      try {
        if (viewportExpansion === -1) {
          const parentElement2 = textNode.parentElement;
          if (!parentElement2) return false;
          try {
            return parentElement2.checkVisibility({
              checkOpacity: true,
              checkVisibilityCSS: true
            });
          } catch (e) {
            const style = window.getComputedStyle(parentElement2);
            return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
          }
        }
        const range = document.createRange();
        range.selectNodeContents(textNode);
        const rects = range.getClientRects();
        if (!rects || rects.length === 0) {
          return false;
        }
        let isAnyRectVisible = false;
        let isAnyRectInViewport = false;
        for (const rect of rects) {
          if (rect.width > 0 && rect.height > 0) {
            isAnyRectVisible = true;
            if (!(rect.bottom < -viewportExpansion || rect.top > window.innerHeight + viewportExpansion || rect.right < -viewportExpansion || rect.left > window.innerWidth + viewportExpansion)) {
              isAnyRectInViewport = true;
              break;
            }
          }
        }
        if (!isAnyRectVisible || !isAnyRectInViewport) {
          return false;
        }
        const parentElement = textNode.parentElement;
        if (!parentElement) return false;
        try {
          return parentElement.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true
          });
        } catch (e) {
          const style = window.getComputedStyle(parentElement);
          return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
        }
      } catch (e) {
        return false;
      }
    }
    function isElementAccepted(element) {
      if (!element || !element.tagName) return false;
      const alwaysAccept = /* @__PURE__ */ new Set([
        "body",
        "div",
        "main",
        "article",
        "section",
        "nav",
        "header",
        "footer"
      ]);
      const tagName = element.tagName.toLowerCase();
      if (alwaysAccept.has(tagName)) return true;
      const leafElementDenyList = /* @__PURE__ */ new Set([
        "svg",
        "script",
        "style",
        "link",
        "meta",
        "noscript",
        "template"
      ]);
      return !leafElementDenyList.has(tagName);
    }
    function isElementVisible(element) {
      const style = getCachedComputedStyle(element);
      return element.offsetWidth > 0 && element.offsetHeight > 0 && style?.visibility !== "hidden" && style?.display !== "none";
    }
    function isInteractiveElement(element) {
      if (!element || element.nodeType !== Node.ELEMENT_NODE) {
        return false;
      }
      const tagName = element.tagName.toLowerCase();
      const style = getCachedComputedStyle(element);
      const interactiveCursors = /* @__PURE__ */ new Set([
        "pointer",
        // Link/clickable elements
        "move",
        // Movable elements
        "text",
        // Text selection
        "grab",
        // Grabbable elements
        "grabbing",
        // Currently grabbing
        "cell",
        // Table cell selection
        "copy",
        // Copy operation
        "alias",
        // Alias creation
        "all-scroll",
        // Scrollable content
        "col-resize",
        // Column resize
        "context-menu",
        // Context menu available
        "crosshair",
        // Precise selection
        "e-resize",
        // East resize
        "ew-resize",
        // East-west resize
        "help",
        // Help available
        "n-resize",
        // North resize
        "ne-resize",
        // Northeast resize
        "nesw-resize",
        // Northeast-southwest resize
        "ns-resize",
        // North-south resize
        "nw-resize",
        // Northwest resize
        "nwse-resize",
        // Northwest-southeast resize
        "row-resize",
        // Row resize
        "s-resize",
        // South resize
        "se-resize",
        // Southeast resize
        "sw-resize",
        // Southwest resize
        "vertical-text",
        // Vertical text selection
        "w-resize",
        // West resize
        "zoom-in",
        // Zoom in
        "zoom-out"
        // Zoom out
      ]);
      const nonInteractiveCursors = /* @__PURE__ */ new Set([
        "not-allowed",
        // Action not allowed
        "no-drop",
        // Drop not allowed
        "wait",
        // Processing
        "progress",
        // In progress
        "initial",
        // Initial value
        "inherit"
        // Inherited value
        //? Let's just include all potentially clickable elements that are not specifically blocked
        // 'none',        // No cursor
        // 'default',     // Default cursor
        // 'auto',        // Browser default
      ]);
      function doesElementHaveInteractivePointer(element2) {
        if (element2.tagName.toLowerCase() === "html") return false;
        if (style?.cursor && interactiveCursors.has(style.cursor)) return true;
        return false;
      }
      let isInteractiveCursor = doesElementHaveInteractivePointer(element);
      if (isInteractiveCursor) {
        return true;
      }
      const interactiveElements = /* @__PURE__ */ new Set([
        "a",
        // Links
        "button",
        // Buttons
        "input",
        // All input types (text, checkbox, radio, etc.)
        "select",
        // Dropdown menus
        "textarea",
        // Text areas
        "details",
        // Expandable details
        "summary",
        // Summary element (clickable part of details)
        "label",
        // Form labels (often clickable)
        "option",
        // Select options
        "optgroup",
        // Option groups
        "fieldset",
        // Form fieldsets (can be interactive with legend)
        "legend"
        // Fieldset legends
      ]);
      const explicitDisableTags = /* @__PURE__ */ new Set([
        "disabled",
        // Standard disabled attribute
        // 'aria-disabled',      // ARIA disabled state
        "readonly"
        // Read-only state
        // 'aria-readonly',     // ARIA read-only state
        // 'aria-hidden',       // Hidden from accessibility
        // 'hidden',            // Hidden attribute
        // 'inert',             // Inert attribute
        // 'aria-inert',        // ARIA inert state
        // 'tabindex="-1"',     // Removed from tab order
        // 'aria-hidden="true"' // Hidden from screen readers
      ]);
      if (interactiveElements.has(tagName)) {
        if (style?.cursor && nonInteractiveCursors.has(style.cursor)) {
          return false;
        }
        for (const disableTag of explicitDisableTags) {
          if (element.hasAttribute(disableTag) || element.getAttribute(disableTag) === "true" || element.getAttribute(disableTag) === "") {
            return false;
          }
        }
        if (element.disabled) {
          return false;
        }
        if (element.readOnly) {
          return false;
        }
        if (element.inert) {
          return false;
        }
        return true;
      }
      const role = element.getAttribute("role");
      const ariaRole = element.getAttribute("aria-role");
      if (element.getAttribute("contenteditable") === "true" || element.isContentEditable) {
        return true;
      }
      if (element.classList && (element.classList.contains("button") || element.classList.contains("dropdown-toggle") || element.getAttribute("data-index") || element.getAttribute("data-toggle") === "dropdown" || element.getAttribute("aria-haspopup") === "true")) {
        return true;
      }
      const interactiveRoles = /* @__PURE__ */ new Set([
        "button",
        // Directly clickable element
        // 'link',            // Clickable link
        "menu",
        // Menu container (ARIA menus)
        "menubar",
        // Menu bar container
        "menuitem",
        // Clickable menu item
        "menuitemradio",
        // Radio-style menu item (selectable)
        "menuitemcheckbox",
        // Checkbox-style menu item (toggleable)
        "radio",
        // Radio button (selectable)
        "checkbox",
        // Checkbox (toggleable)
        "tab",
        // Tab (clickable to switch content)
        "switch",
        // Toggle switch (clickable to change state)
        "slider",
        // Slider control (draggable)
        "spinbutton",
        // Number input with up/down controls
        "combobox",
        // Dropdown with text input
        "searchbox",
        // Search input field
        "textbox",
        // Text input field
        "listbox",
        // Selectable list
        "option",
        // Selectable option in a list
        "scrollbar"
        // Scrollable control
      ]);
      const hasInteractiveRole = interactiveElements.has(tagName) || role && interactiveRoles.has(role) || ariaRole && interactiveRoles.has(ariaRole);
      if (hasInteractiveRole) return true;
      try {
        if (typeof getEventListeners === "function") {
          const listeners = getEventListeners(element);
          const mouseEvents = ["click", "mousedown", "mouseup", "dblclick"];
          for (const eventType of mouseEvents) {
            if (listeners[eventType] && listeners[eventType].length > 0) {
              return true;
            }
          }
        }
        const getEventListenersForNode = element?.ownerDocument?.defaultView?.getEventListenersForNode || window.getEventListenersForNode;
        if (typeof getEventListenersForNode === "function") {
          const listeners = getEventListenersForNode(element);
          const interactionEvents = [
            "click",
            "mousedown",
            "mouseup",
            "keydown",
            "keyup",
            "submit",
            "change",
            "input",
            "focus",
            "blur"
          ];
          for (const eventType of interactionEvents) {
            for (const listener of listeners) {
              if (listener.type === eventType) {
                return true;
              }
            }
          }
        }
        const commonMouseAttrs = ["onclick", "onmousedown", "onmouseup", "ondblclick"];
        for (const attr of commonMouseAttrs) {
          if (element.hasAttribute(attr) || typeof element[attr] === "function") {
            return true;
          }
        }
      } catch (e) {
      }
      if (isScrollableElement(element)) {
        return true;
      }
      return false;
    }
    function isTopElement(element) {
      if (viewportExpansion === -1) {
        return true;
      }
      const rects = getCachedClientRects(element);
      if (!rects || rects.length === 0) {
        return false;
      }
      let isAnyRectInViewport = false;
      for (const rect2 of rects) {
        if (rect2.width > 0 && rect2.height > 0 && !// Only check non-empty rects
        (rect2.bottom < -viewportExpansion || rect2.top > window.innerHeight + viewportExpansion || rect2.right < -viewportExpansion || rect2.left > window.innerWidth + viewportExpansion)) {
          isAnyRectInViewport = true;
          break;
        }
      }
      if (!isAnyRectInViewport) {
        return false;
      }
      let doc = element.ownerDocument;
      if (doc !== window.document) {
        return true;
      }
      let rect = Array.from(rects).find((r) => r.width > 0 && r.height > 0);
      if (!rect) {
        return false;
      }
      const shadowRoot = element.getRootNode();
      if (shadowRoot instanceof ShadowRoot) {
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        try {
          const topEl = shadowRoot.elementFromPoint(centerX, centerY);
          if (!topEl) return false;
          let current = topEl;
          while (current && current !== shadowRoot) {
            if (current === element) return true;
            current = current.parentElement;
          }
          return false;
        } catch (e) {
          return true;
        }
      }
      const margin = 5;
      const checkPoints = [
        // Initially only this was used, but it was not enough
        { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
        { x: rect.left + margin, y: rect.top + margin },
        // top left
        // { x: rect.right - margin, y: rect.top + margin },    // top right
        // { x: rect.left + margin, y: rect.bottom - margin },  // bottom left
        { x: rect.right - margin, y: rect.bottom - margin }
        // bottom right
      ];
      return checkPoints.some(({ x, y }) => {
        try {
          const topEl = document.elementFromPoint(x, y);
          if (!topEl) return false;
          let current = topEl;
          while (current && current !== document.documentElement) {
            if (current === element) return true;
            current = current.parentElement;
          }
          return false;
        } catch (e) {
          return true;
        }
      });
    }
    function isInExpandedViewport(element, viewportExpansion2) {
      if (viewportExpansion2 === -1) {
        return true;
      }
      const rects = element.getClientRects();
      if (!rects || rects.length === 0) {
        const boundingRect = getCachedBoundingRect(element);
        if (!boundingRect || boundingRect.width === 0 || boundingRect.height === 0) {
          return false;
        }
        return !(boundingRect.bottom < -viewportExpansion2 || boundingRect.top > window.innerHeight + viewportExpansion2 || boundingRect.right < -viewportExpansion2 || boundingRect.left > window.innerWidth + viewportExpansion2);
      }
      for (const rect of rects) {
        if (rect.width === 0 || rect.height === 0) continue;
        if (!(rect.bottom < -viewportExpansion2 || rect.top > window.innerHeight + viewportExpansion2 || rect.right < -viewportExpansion2 || rect.left > window.innerWidth + viewportExpansion2)) {
          return true;
        }
      }
      return false;
    }
    const INTERACTIVE_ARIA_ATTRS = [
      "aria-expanded",
      "aria-checked",
      "aria-selected",
      "aria-pressed",
      "aria-haspopup",
      "aria-controls",
      "aria-owns",
      "aria-activedescendant",
      "aria-valuenow",
      "aria-valuetext",
      "aria-valuemax",
      "aria-valuemin",
      "aria-autocomplete"
    ];
    function hasInteractiveAria(el) {
      for (let i = 0; i < INTERACTIVE_ARIA_ATTRS.length; i++) {
        if (el.hasAttribute(INTERACTIVE_ARIA_ATTRS[i])) return true;
      }
      return false;
    }
    const DISTINCT_INTERACTIVE_TAGS = /* @__PURE__ */ new Set([
      "a",
      "button",
      "input",
      "select",
      "textarea",
      "summary",
      "details",
      "label",
      "option",
      "li"
    ]);
    const DISTINCT_INTERACTIVE_ROLES = /* @__PURE__ */ new Set([
      "button",
      "link",
      "menuitem",
      "menuitemradio",
      "menuitemcheckbox",
      "radio",
      "checkbox",
      "tab",
      "switch",
      "slider",
      "spinbutton",
      "combobox",
      "searchbox",
      "textbox",
      "listbox",
      "listitem",
      "treeitem",
      "row",
      "option",
      "scrollbar"
    ]);
    function isHeuristicallyInteractive(element) {
      if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;
      if (!isElementVisible(element)) return false;
      const hasInteractiveAttributes = element.hasAttribute("role") || element.hasAttribute("tabindex") || element.hasAttribute("onclick") || typeof element.onclick === "function";
      const hasInteractiveClass = /\b(btn|clickable|menu|item|entry|link)\b/i.test(
        element.className || ""
      );
      const isInKnownContainer = Boolean(
        element.closest('button,a,[role="button"],.menu,.dropdown,.list,.toolbar')
      );
      const hasVisibleChildren = [...element.children].some(isElementVisible);
      const isParentBody = element.parentElement && element.parentElement.isSameNode(document.body);
      return (isInteractiveElement(element) || hasInteractiveAttributes || hasInteractiveClass) && hasVisibleChildren && isInKnownContainer && !isParentBody;
    }
    function isElementDistinctInteraction(element) {
      if (!element || element.nodeType !== Node.ELEMENT_NODE) {
        return false;
      }
      const tagName = element.tagName.toLowerCase();
      const role = element.getAttribute("role");
      if (tagName === "iframe") {
        return true;
      }
      if (DISTINCT_INTERACTIVE_TAGS.has(tagName)) {
        return true;
      }
      if (role && DISTINCT_INTERACTIVE_ROLES.has(role)) {
        return true;
      }
      if (element.isContentEditable || element.getAttribute("contenteditable") === "true") {
        return true;
      }
      if (element.hasAttribute("data-testid") || element.hasAttribute("data-cy") || element.hasAttribute("data-test")) {
        return true;
      }
      if (element.hasAttribute("onclick") || typeof element.onclick === "function") {
        return true;
      }
      if (hasInteractiveAria(element)) {
        return true;
      }
      try {
        const getEventListenersForNode = element?.ownerDocument?.defaultView?.getEventListenersForNode || window.getEventListenersForNode;
        if (typeof getEventListenersForNode === "function") {
          const listeners = getEventListenersForNode(element);
          const interactionEvents = [
            "click",
            "mousedown",
            "mouseup",
            "keydown",
            "keyup",
            "submit",
            "change",
            "input",
            "focus",
            "blur"
          ];
          for (const eventType of interactionEvents) {
            for (const listener of listeners) {
              if (listener.type === eventType) {
                return true;
              }
            }
          }
        }
        const commonEventAttrs = [
          "onmousedown",
          "onmouseup",
          "onkeydown",
          "onkeyup",
          "onsubmit",
          "onchange",
          "oninput",
          "onfocus",
          "onblur"
        ];
        if (commonEventAttrs.some((attr) => element.hasAttribute(attr))) {
          return true;
        }
      } catch (e) {
      }
      if (isHeuristicallyInteractive(element)) {
        return true;
      }
      if (extraData.get(element)?.scrollable) {
        return true;
      }
      return false;
    }
    function handleHighlighting(nodeData, node, isParentHighlighted) {
      if (!nodeData.isInteractive) return false;
      let shouldHighlight = false;
      if (!isParentHighlighted) {
        shouldHighlight = true;
      } else {
        if (isElementDistinctInteraction(node)) {
          shouldHighlight = true;
        } else {
          shouldHighlight = false;
        }
      }
      if (shouldHighlight) {
        nodeData.isInViewport = isInExpandedViewport(node, viewportExpansion);
        if (nodeData.isInViewport || viewportExpansion === -1) {
          nodeData.highlightIndex = highlightIndex++;
          return true;
        } else {
        }
      }
      return false;
    }
    function buildDomTree(node, parentIframe = null, isParentHighlighted = false) {
      if (!node || node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.TEXT_NODE) {
        return null;
      }
      if (node.getAttribute && node.getAttribute("aria-hidden") === "true") {
        return null;
      }
      if (node === document.body) {
        const nodeData2 = {
          tagName: "body",
          children: []
        };
        for (const child of node.childNodes) {
          const domElement = buildDomTree(child, parentIframe, false);
          if (domElement) nodeData2.children.push(domElement);
        }
        const id2 = `${ID.current++}`;
        DOM_HASH_MAP[id2] = nodeData2;
        return id2;
      }
      if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.TEXT_NODE) {
        return null;
      }
      if (node.nodeType === Node.TEXT_NODE) {
        const textContent = node.textContent?.trim();
        if (!textContent) {
          return null;
        }
        const parentElement = node.parentElement;
        if (!parentElement || parentElement.tagName.toLowerCase() === "script") {
          return null;
        }
        const id2 = `${ID.current++}`;
        DOM_HASH_MAP[id2] = {
          type: "TEXT_NODE",
          text: textContent,
          isVisible: isTextNodeVisible(node)
        };
        return id2;
      }
      if (node.nodeType === Node.ELEMENT_NODE && !isElementAccepted(node)) {
        return null;
      }
      if (viewportExpansion !== -1 && !node.shadowRoot) {
        const rect = getCachedBoundingRect(node);
        const style = getCachedComputedStyle(node);
        const isFixedOrSticky = style && (style.position === "fixed" || style.position === "sticky");
        const hasSize = node.offsetWidth > 0 || node.offsetHeight > 0;
        if (!rect || !isFixedOrSticky && !hasSize && (rect.bottom < -viewportExpansion || rect.top > window.innerHeight + viewportExpansion || rect.right < -viewportExpansion || rect.left > window.innerWidth + viewportExpansion)) {
          return null;
        }
      }
      const nodeData = {
        tagName: node.tagName.toLowerCase(),
        children: []
      };
      let nodeWasHighlighted = false;
      if (node.nodeType === Node.ELEMENT_NODE) {
        nodeData.isVisible = isElementVisible(node);
        if (nodeData.isVisible) {
          nodeData.isTopElement = isTopElement(node);
          const role = node.getAttribute("role");
          const isMenuContainer = role === "menu" || role === "menubar" || role === "listbox";
          if (nodeData.isTopElement || isMenuContainer) {
            nodeData.isInteractive = isInteractiveElement(node);
            nodeWasHighlighted = handleHighlighting(nodeData, node, isParentHighlighted);
            nodeData.ref = node;
          }
        }
      }
      if (node.tagName) {
        const tagName = node.tagName.toLowerCase();
        if (tagName === "iframe") {
          try {
            const iframeDoc = node.contentDocument || node.contentWindow?.document;
            if (iframeDoc) {
              for (const child of iframeDoc.childNodes) {
                const domElement = buildDomTree(child, node, false);
                if (domElement) nodeData.children.push(domElement);
              }
            } else if (nodeData.isVisible) {
              unreadFrames.push(node);
            }
          } catch {
            if (nodeData.isVisible) unreadFrames.push(node);
          }
        } else if (node.isContentEditable || node.getAttribute("contenteditable") === "true" || node.id === "tinymce" || node.classList.contains("mce-content-body") || tagName === "body" && node.getAttribute("data-id")?.startsWith("mce_")) {
          for (const child of node.childNodes) {
            const domElement = buildDomTree(child, parentIframe, nodeWasHighlighted);
            if (domElement) nodeData.children.push(domElement);
          }
        } else {
          if (node.shadowRoot) {
            nodeData.shadowRoot = true;
            for (const child of node.shadowRoot.childNodes) {
              const domElement = buildDomTree(child, parentIframe, nodeWasHighlighted);
              if (domElement) nodeData.children.push(domElement);
            }
          }
          for (const child of node.childNodes) {
            const passHighlightStatusToChild = nodeWasHighlighted || isParentHighlighted;
            const domElement = buildDomTree(child, parentIframe, passHighlightStatusToChild);
            if (domElement) nodeData.children.push(domElement);
          }
        }
      }
      if (nodeData.tagName === "a" && nodeData.children.length === 0 && !node.hasAttribute("href")) {
        const rect = getCachedBoundingRect(node);
        const hasSize = rect && rect.width > 0 && rect.height > 0 || node.offsetWidth > 0 || node.offsetHeight > 0;
        if (!hasSize) {
          return null;
        }
      }
      nodeData.extra = extraData.get(node) || null;
      const id = `${ID.current++}`;
      DOM_HASH_MAP[id] = nodeData;
      return id;
    }
    const rootId = buildDomTree(document.body);
    DOM_CACHE.clearCache();
    return { rootId, map: DOM_HASH_MAP, unreadFrames };
  }

  // text.js
  function treeToText({ rootId, map }, describe) {
    const lines = [];
    const clean = (text) => text.replace(/\s+/g, " ").trim();
    const textUntilNextClickable = (node) => {
      const parts = [];
      const collect = (current) => {
        if (current !== node && current.highlightIndex !== void 0) return;
        if (current.type === "TEXT_NODE") {
          if (current.isVisible) parts.push(clean(current.text));
        } else {
          for (const child of current.children) collect(map[child]);
        }
      };
      collect(node);
      return parts.join(" ");
    };
    const processNode = (node, parent, insideClickable) => {
      if (node.type === "TEXT_NODE") {
        if (!insideClickable && node.isVisible && parent.isVisible && parent.isTopElement) lines.push(clean(node.text));
        return;
      }
      const clickable = node.highlightIndex !== void 0;
      if (clickable) {
        const attributes = describe(node.ref);
        lines.push(`[${node.highlightIndex}]<${node.tagName}${attributes ? ` ${attributes}` : ""}>${textUntilNextClickable(node)}`);
      }
      for (const child of node.children) processNode(map[child], node, insideClickable || clickable);
    };
    const root = map[rootId];
    if (root) processNode({ ...root, isVisible: true, isTopElement: true }, null, false);
    return lines.join("\n");
  }

  // actions.js
  var waitFor = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1e3));
  var lastClickedElement = null;
  function blurLastClickedElement() {
    if (lastClickedElement) {
      lastClickedElement.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
      lastClickedElement.dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
      lastClickedElement.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
      lastClickedElement.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
      lastClickedElement.blur();
      lastClickedElement = null;
    }
  }
  function framesOf(element) {
    const frames = [];
    let frame = element.ownerDocument.defaultView?.frameElement;
    while (frame) {
      frames.push(frame);
      frame = frame.ownerDocument.defaultView?.frameElement;
    }
    return frames;
  }
  function scrollIntoViewIfNeeded(element) {
    for (const el of [element, ...framesOf(element)]) {
      if (typeof el.scrollIntoViewIfNeeded === "function") el.scrollIntoViewIfNeeded();
      else el.scrollIntoView({ behavior: "instant", block: "center", inline: "nearest" });
    }
  }
  function middle(element) {
    const rect = [...element.getClientRects()].find((r) => r.width > 0 && r.height > 0) ?? element.getBoundingClientRect();
    const view = element.ownerDocument.defaultView;
    return {
      x: (Math.max(0, rect.left) + Math.min(view.innerWidth, rect.right)) / 2,
      y: (Math.max(0, rect.top) + Math.min(view.innerHeight, rect.bottom)) / 2
    };
  }
  function topPoint(element, { x, y }, visit = () => {
  }) {
    for (const frame of framesOf(element)) {
      const rect = frame.getBoundingClientRect();
      x += rect.left + frame.clientLeft;
      y += rect.top + frame.clientTop;
      visit(frame, x, y);
    }
    return { x, y };
  }
  function hitTest(element, point) {
    const hit = element.getRootNode().elementFromPoint(point.x, point.y);
    const inside = element.contains(hit);
    if (!hit || !inside && ![...element.labels ?? []].some((label) => label.contains(hit))) return null;
    let covered = false;
    topPoint(element, point, (frame, x, y) => {
      if (frame.getRootNode().elementFromPoint(x, y) !== frame) covered = true;
    });
    for (let host = element.getRootNode().host; host; host = host.getRootNode().host) {
      const above = host.getRootNode().elementFromPoint(point.x, point.y);
      if (!above || !(host.contains(above) || above.contains(host))) covered = true;
    }
    if (covered) return null;
    return inside ? hit : element;
  }
  async function approach(element, hooks) {
    const stop = hooks.check();
    if (stop) return { stop };
    scrollIntoViewIfNeeded(element);
    hooks.move(topPoint(element, middle(element)));
    await waitFor(0.4);
    const changed = hooks.check();
    if (changed) return { stop: changed };
    const point = middle(element);
    const target = hooks.unhide(() => hitTest(element, point));
    if (!target) return { stop: "element_covered" };
    const refused = hooks.check(target);
    return refused ? { stop: refused } : { target, point };
  }
  async function clickElement(element, hooks) {
    const { stop, target, point } = await approach(element, hooks);
    if (stop) return stop;
    hooks.acting();
    blurLastClickedElement();
    lastClickedElement = element;
    const pointerOpts = { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, pointerType: "mouse" };
    const mouseOpts = { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, button: 0 };
    target.dispatchEvent(new PointerEvent("pointerover", pointerOpts));
    target.dispatchEvent(new PointerEvent("pointerenter", { ...pointerOpts, bubbles: false }));
    target.dispatchEvent(new MouseEvent("mouseover", mouseOpts));
    target.dispatchEvent(new MouseEvent("mouseenter", { ...mouseOpts, bubbles: false }));
    target.dispatchEvent(new PointerEvent("pointerdown", pointerOpts));
    target.dispatchEvent(new MouseEvent("mousedown", mouseOpts));
    element.focus({ preventScroll: true });
    target.dispatchEvent(new PointerEvent("pointerup", pointerOpts));
    target.dispatchEvent(new MouseEvent("mouseup", mouseOpts));
    const changed = hooks.check(target);
    if (changed) return changed;
    target.click();
    return null;
  }
  function setValue(element, value) {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set.call(element, value);
  }
  async function inputTextElement(element, text, hooks) {
    const stop = await clickElement(element, hooks);
    if (stop) return stop;
    await waitFor(0.1);
    const changed = hooks.check();
    if (changed) return changed;
    if (!element.isContentEditable) {
      setValue(element, text);
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      await waitFor(0.1);
      return null;
    }
    const before = (inputType, data) => element.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data }));
    const after = (inputType, data) => element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, data }));
    if (before("deleteContent")) {
      element.innerText = "";
      after("deleteContent");
    }
    if (before("insertText", text)) {
      element.innerText = text;
      after("insertText", text);
    }
    if (element.innerText.trim() !== text.trim()) {
      element.focus();
      const doc = element.ownerDocument;
      const selection = doc.defaultView.getSelection();
      const range = doc.createRange();
      range.selectNodeContents(element);
      selection?.removeAllRanges();
      selection?.addRange(range);
      doc.execCommand("delete", false);
      doc.execCommand("insertText", false, text);
    }
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.blur();
    await waitFor(0.1);
    return null;
  }
  async function selectOptionElement(element, optionText, hooks) {
    const find = () => [...element.options].find((option2) => !option2.disabled && option2.text.trim() === optionText.trim());
    if (!find()) return "no_such_option";
    const { stop } = await approach(element, hooks);
    if (stop) return stop;
    const option = find();
    if (!option) return "no_such_option";
    hooks.acting();
    option.selected = true;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(0.1);
    return null;
  }

  // entry.js
  globalThis.AquamarinePageController ??= { domTree, treeToText, clickElement, inputTextElement, selectOptionElement, topPoint };
})();

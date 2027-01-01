import { describe, expect, it, vi } from "vitest";
import type { Page } from "patchright-core";
import { describeLoginPage, isLoginPath, loginUrlFor, tryLogin, waitFor, waitForSignedInPage } from "../demo/page-actions.js";

/** Fake landing page: the "Log in" link appears after a delay, /login after a click. */
function makeLandingPage() {
  const linkReadyAt = Date.now() + 80;
  let passwordReadyAt = Infinity;
  let linkClicks = 0;
  let emailValue = "";
  let passwordValue = "";
  let submits = 0;

  const passwordLocator = {
    count: async () => (Date.now() >= passwordReadyAt ? 1 : 0),
    isVisible: async () => Date.now() >= passwordReadyAt,
    fill: async (value: string) => {
      passwordValue = value;
    },
    press: async () => {
      submits++;
    },
    click: async () => undefined,
  };
  const signInLink = {
    isVisible: async () => Date.now() >= linkReadyAt && passwordReadyAt === Infinity,
    click: async () => {
      linkClicks++;
      passwordReadyAt = Date.now() + 60;
    },
    innerText: async () => "Log in",
    getAttribute: async () => null,
  };
  const emailLocator = {
    count: async () => (Date.now() >= passwordReadyAt ? 1 : 0),
    isVisible: async () => Date.now() >= passwordReadyAt,
    fill: async (value: string) => {
      emailValue = value;
    },
  };
  const submitLocator = {
    count: async () => 1,
    click: async () => {
      submits++;
    },
  };
  const page = {
    url: () => (passwordReadyAt === Infinity ? "https://app.rayern.com.ng/" : "https://app.rayern.com.ng/login"),
    locator: (selector: string) => {
      if (selector.includes('input[type="password"]')) {
        return { count: passwordLocator.count, nth: () => passwordLocator, first: () => passwordLocator };
      }
      if (selector.startsWith("a, button")) {
        return {
          filter: () => ({ count: async () => 1, nth: () => signInLink }),
          count: async () => 1,
          nth: () => signInLink,
        };
      }
      if (selector.includes('input[type="email"]')) {
        return { first: () => emailLocator };
      }
      if (selector.includes('button[type="submit"]')) {
        return { count: submitLocator.count, first: () => submitLocator };
      }
      return {
        count: async () => 0,
        nth: () => signInLink,
        first: () => ({ isVisible: async () => false }),
        innerText: async () => "",
      };
    },
    waitForLoadState: async () => undefined,
  };
  return {
    page: page as unknown as Page,
    state: () => ({ linkClicks, emailValue, passwordValue, submits }),
  };
}

/** Fake signed-in app page: shows a sign-out control (or plain menu buttons). */
function makeSignedInPage(withSignOutControl: boolean) {
  let signedIn = true;
  let signOutClicks = 0;
  let clearedCookies = false;
  let clearedStorage = false;
  let gotoUrl = "";
  let emailValue = "";
  let passwordValue = "";
  let submits = 0;

  const passwordLocator = {
    count: async () => (signedIn ? 0 : 1),
    isVisible: async () => !signedIn,
    fill: async (value: string) => {
      passwordValue = value;
    },
    press: async () => {
      submits++;
    },
    click: async () => undefined,
  };
  const signOutButton = {
    isVisible: async () => signedIn,
    innerText: async () => "Log out",
    getAttribute: async () => null,
    click: async () => {
      signOutClicks++;
      signedIn = false;
    },
  };
  const plainButton = {
    isVisible: async () => signedIn,
    innerText: async () => "Projects",
    getAttribute: async () => null,
    click: async () => undefined,
  };
  const signInLink = {
    isVisible: async () => false,
    innerText: async () => "Log in",
    getAttribute: async () => null,
    click: async () => undefined,
  };
  const emailLocator = {
    count: async () => (signedIn ? 0 : 1),
    isVisible: async () => !signedIn,
    fill: async (value: string) => {
      emailValue = value;
    },
  };
  const submitLocator = {
    count: async () => 1,
    click: async () => {
      submits++;
    },
  };
  const page = {
    url: () => (signedIn ? "https://app.rayern.com.ng/dashboard" : "https://app.rayern.com.ng/login"),
    goto: async (url: string) => {
      gotoUrl = url;
      signedIn = false;
      return null;
    },
    reload: async () => undefined,
    context: () => ({
      clearCookies: async () => {
        clearedCookies = true;
        signedIn = false;
      },
    }),
    evaluate: async () => {
      clearedStorage = true;
    },
    locator: (selector: string) => {
      if (selector.includes('input[type="password"]')) {
        return { count: passwordLocator.count, nth: () => passwordLocator, first: () => passwordLocator };
      }
      if (selector.startsWith("a, button")) {
        return {
          filter: () => ({ count: async () => 0, nth: () => signInLink }),
          count: async () => (signedIn ? 2 : 0),
          nth: (i: number) => (withSignOutControl && i === 0 ? signOutButton : plainButton),
        };
      }
      if (selector === "body") return { innerText: async () => "Dashboard content ".repeat(20) };
      if (selector.includes('input[type="email"]')) return { first: () => emailLocator };
      if (selector.includes('button[type="submit"]')) {
        return { count: submitLocator.count, first: () => submitLocator };
      }
      return {
        count: async () => 0,
        nth: () => signInLink,
        first: () => ({ isVisible: async () => false }),
        innerText: async () => "",
      };
    },
    waitForLoadState: async () => undefined,
  };
  return {
    page: page as unknown as Page,
    state: () => ({ signOutClicks, clearedCookies, clearedStorage, gotoUrl, emailValue, passwordValue, submits }),
  };
}

/** Fake page that never renders a login form or a sign-in link. */
function makeBlankPage() {
  const page = {
    url: () => "https://app.rayern.com.ng/",
    locator: (selector: string) => {
      if (selector === "body") return { innerText: async () => "Coming soon" };
      return {
        count: async () => 0,
        nth: () => ({ isVisible: async () => false, innerText: async () => "", getAttribute: async () => null }),
        first: () => ({ isVisible: async () => false }),
      };
    },
  };
  return page as unknown as Page;
}

describe("waitFor helper", () => {
  it("returns the value once the check passes", async () => {
    let calls = 0;
    const value = await waitFor(
      async () => {
        calls++;
        return calls >= 3 ? "ready" : null;
      },
      2_000,
      10
    );
    expect(value).toBe("ready");
    expect(calls).toBe(3);
  });

  it("returns null when the wait runs out", async () => {
    let calls = 0;
    const value = await waitFor(
      async () => {
        calls++;
        return null;
      },
      40,
      10
    );
    expect(value).toBeNull();
    expect(calls).toBeGreaterThan(0);
  });
});

describe("isLoginPath", () => {
  it("matches login and auth paths only", () => {
    expect(isLoginPath("https://app.rayern.com.ng/login")).toBe(true);
    expect(isLoginPath("https://app.rayern.com.ng/sign-in?next=1")).toBe(true);
    expect(isLoginPath("https://app.rayern.com.ng/dashboard")).toBe(false);
    expect(isLoginPath("not a url")).toBe(false);
  });
});

describe("loginUrlFor", () => {
  it("builds the login page from the app link's origin plus /login", () => {
    expect(loginUrlFor("https://app.rayern.com.ng/")).toBe("https://app.rayern.com.ng/login");
    expect(loginUrlFor("https://app.rayern.com.ng/dashboard?tab=1")).toBe("https://app.rayern.com.ng/login");
    expect(loginUrlFor("http://localhost:5173")).toBe("http://localhost:5173/login");
    expect(loginUrlFor("not a url")).toBe("not a url");
  });
});

describe("tryLogin", () => {
  it("signs out of a signed-in page through the app's sign-out control, then signs in", async () => {
    const { page, state } = makeSignedInPage(true);
    const result = await tryLogin(page, "user@example.com", "secret-pass", {
      waitMs: 1_000,
      pollMs: 15,
      loginUrl: "https://app.rayern.com.ng/login",
    });
    expect(result).toBe("submitted");
    expect(state().signOutClicks).toBe(1);
    expect(state().clearedCookies).toBe(false);
    expect(state().emailValue).toBe("user@example.com");
    expect(state().passwordValue).toBe("secret-pass");
    expect(state().submits).toBe(1);
  });

  it("clears cookies and local storage, then opens /login, when no sign-out control is found", async () => {
    const { page, state } = makeSignedInPage(false);
    const result = await tryLogin(page, "user@example.com", "secret-pass", {
      waitMs: 1_000,
      pollMs: 15,
      loginUrl: "https://app.rayern.com.ng/login",
    });
    expect(result).toBe("submitted");
    expect(state().signOutClicks).toBe(0);
    expect(state().clearedCookies).toBe(true);
    expect(state().clearedStorage).toBe(true);
    expect(state().gotoUrl).toBe("https://app.rayern.com.ng/login");
    expect(state().emailValue).toBe("user@example.com");
    expect(state().passwordValue).toBe("secret-pass");
    expect(state().submits).toBe(1);
  });

  it("waits for a delayed Log in link, clicks it, waits for the form, and signs in", async () => {
    const { page, state } = makeLandingPage();
    const result = await tryLogin(page, "user@example.com", "secret-pass", { waitMs: 1_000, pollMs: 15 });
    expect(result).toBe("submitted");
    expect(state().linkClicks).toBe(1);
    expect(state().emailValue).toBe("user@example.com");
    expect(state().passwordValue).toBe("secret-pass");
    expect(state().submits).toBe(1);
  });

  it("reloads a still-blank page once after the reload delay, then signs in", async () => {
    // Stalled first load: the page is blank until reload() is called once.
    let reloads = 0;
    let reloaded = false;
    let passwordReady = false;
    let emailValue = "";
    let passwordValue = "";
    let submits = 0;
    const passwordLocator = {
      count: async () => (passwordReady ? 1 : 0),
      isVisible: async () => passwordReady,
      fill: async (value: string) => {
        passwordValue = value;
      },
      press: async () => {
        submits++;
      },
      click: async () => undefined,
    };
    const signInLink = {
      isVisible: async () => reloaded && !passwordReady,
      click: async () => {
        passwordReady = true;
      },
      innerText: async () => "Log in",
      getAttribute: async () => null,
    };
    const emailLocator = {
      count: async () => (passwordReady ? 1 : 0),
      isVisible: async () => passwordReady,
      fill: async (value: string) => {
        emailValue = value;
      },
    };
    const submitLocator = {
      count: async () => 1,
      click: async () => {
        submits++;
      },
    };
    const page = {
      url: () => (passwordReady ? "https://app.rayern.com.ng/login" : "https://app.rayern.com.ng/"),
      reload: async () => {
        reloads++;
        reloaded = true;
      },
      locator: (selector: string) => {
        if (selector.includes('input[type="password"]')) {
          return { count: passwordLocator.count, nth: () => passwordLocator, first: () => passwordLocator };
        }
        if (selector.startsWith("a, button")) {
          return {
            filter: () => ({ count: async () => (reloaded ? 1 : 0), nth: () => signInLink }),
            count: async () => (reloaded ? 1 : 0),
            nth: () => signInLink,
          };
        }
        if (selector === "body") return { innerText: async () => (reloaded ? "Welcome" : "") };
        if (selector.includes('input[type="email"]')) return { first: () => emailLocator };
        if (selector.includes('button[type="submit"]')) {
          return { count: submitLocator.count, first: () => submitLocator };
        }
        return {
          count: async () => 0,
          nth: () => signInLink,
          first: () => ({ isVisible: async () => false }),
          innerText: async () => "",
        };
      },
      waitForLoadState: async () => undefined,
    };
    const result = await tryLogin(page as unknown as Page, "user@example.com", "secret-pass", {
      waitMs: 1_000,
      pollMs: 15,
      reloadAfterMs: 50,
    });
    expect(result).toBe("submitted");
    expect(reloads).toBe(1);
    expect(emailValue).toBe("user@example.com");
    expect(passwordValue).toBe("secret-pass");
    expect(submits).toBe(1);
  });

  it("returns no_login_form after the wait when nothing appears, and reports the page seen", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const page = makeBlankPage();
      const result = await tryLogin(page, "user@example.com", "secret-pass", {
        waitMs: 60,
        pollMs: 15,
        reloadAfterMs: 20,
      });
      expect(result).toBe("no_login_form");
      const summary = await describeLoginPage(page);
      expect(summary).toBe("https://app.rayern.com.ng/");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("https://app.rayern.com.ng/"));
    } finally {
      warn.mockRestore();
    }
  });

  it("waits until the login form is gone and the URL is off the login page", async () => {
    // The password field and the /login URL stay for 80ms after sign-in.
    const readyAt = Date.now() + 80;
    const passwordLocator = {
      count: async () => 1,
      isVisible: async () => Date.now() < readyAt,
    };
    const page = {
      url: () => (Date.now() < readyAt ? "https://app.rayern.com.ng/login" : "https://app.rayern.com.ng/dashboard"),
      locator: () => ({ count: passwordLocator.count, nth: () => passwordLocator, first: () => passwordLocator }),
    } as unknown as Page;
    const started = Date.now();
    const ready = await waitForSignedInPage(page, { waitMs: 1_000, pollMs: 10 });
    expect(ready).toBe(true);
    expect(Date.now()).toBeGreaterThanOrEqual(readyAt);
  });

  it("returns false when the login form is still on the page after the wait", async () => {
    const passwordLocator = {
      count: async () => 1,
      isVisible: async () => true,
    };
    const page = {
      url: () => "https://app.rayern.com.ng/login",
      locator: () => ({ count: passwordLocator.count, nth: () => passwordLocator, first: () => passwordLocator }),
    } as unknown as Page;
    const ready = await waitForSignedInPage(page, { waitMs: 40, pollMs: 10 });
    expect(ready).toBe(false);
  });

  it("lists visible button and link labels in describeLoginPage", async () => {
    const linkVisible = {
      isVisible: async () => true,
      innerText: async () => "Log in",
      getAttribute: async () => null,
    };
    const page = {
      url: () => "https://app.rayern.com.ng/",
      locator: () => ({
        count: async () => 2,
        nth: (i: number) =>
          i === 0
            ? linkVisible
            : { isVisible: async () => true, innerText: async () => "Sign up", getAttribute: async () => null },
      }),
    } as unknown as Page;
    const summary = await describeLoginPage(page);
    expect(summary).toBe('https://app.rayern.com.ng/ (visible buttons and links: "Log in", "Sign up")');
  });
});

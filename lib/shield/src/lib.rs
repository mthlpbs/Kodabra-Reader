//! Brave's adblock engine (adblock-rust) compiled for the reader web sheet.
//! Network requests are blocked with declarativeNetRequest. This engine hides
//! the ad elements those requests would have drawn, including first-party ads.

use adblock::lists::{FilterSet, ParseOptions};
use adblock::request::Request;
use adblock::Engine;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen]
pub struct Shield {
    engine: Engine,
}

fn css(selectors: impl IntoIterator<Item = impl AsRef<str>>) -> String {
    let mut out = String::new();
    for selector in selectors {
        let selector = selector.as_ref().trim();
        if selector.is_empty() {
            continue;
        }
        out.push_str(selector);
        out.push_str("{display:none!important}");
    }
    out
}

#[wasm_bindgen]
impl Shield {
    /// `rules` is one or more Adblock Plus lists joined together.
    pub fn parse(rules: &str) -> Shield {
        let mut filters = FilterSet::new(false);
        filters.add_filter_list(rules.to_string(), ParseOptions::default());
        Shield {
            engine: Engine::new_with_filter_set(filters),
        }
    }

    /// True when the engine would cancel this request.
    pub fn blocked(&self, url: &str, source: &str, kind: &str) -> bool {
        let Ok(request) = Request::new(url, source, kind, "get") else {
            return false;
        };
        self.engine.check_network_request(&request).should_block()
    }

    /// CSS that hides elements EasyList already knows about for this page.
    pub fn cosmetic_css(&self, url: &str) -> String {
        css(self.engine.url_cosmetic_resources(url).hide_selectors)
    }

    /// Generic class and id rules. `classes` and `ids` are newline-separated.
    pub fn hidden_css(&self, url: &str, classes: &str, ids: &str) -> String {
        let resources = self.engine.url_cosmetic_resources(url);
        if resources.generichide {
            return String::new();
        }
        let classes: Vec<&str> = classes.split('\n').filter(|s| !s.is_empty()).collect();
        let ids: Vec<&str> = ids.split('\n').filter(|s| !s.is_empty()).collect();
        css(self.engine.hidden_class_id_selectors(
            classes,
            ids,
            &resources.exceptions,
        ))
    }
}

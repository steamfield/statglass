//! A failed invocation: the typed error, its `next` instruction, and how each audience
//! sees it. `--json` leaves stdout empty and writes one [`CliErrorEnvelope`] as the last
//! stderr line; text modes write the fixed message, detail lines and `Next:`.

use statglass_query::{CliErrorEnvelope, ClientError, ErrorDetails, ErrorTag, QueryError};

use crate::audience::Style;

#[derive(Debug)]
pub struct Failure {
    pub error: Box<QueryError>,
    /// Text a text-mode run prints on stdout before failing (`doctor`'s findings). Never
    /// written under `--json`, where stdout stays empty on failure.
    pub preface: Option<String>,
}

impl Failure {
    pub fn new(tag: ErrorTag, details: ErrorDetails) -> Self {
        Self::from(QueryError::new(tag).with_details(details))
    }

    /// A `Usage` failure about `input`, with `hint` saying what was wrong.
    pub fn usage(input: Option<&str>, hint: impl Into<String>, suggestions: Vec<String>) -> Self {
        Self::new(
            ErrorTag::Usage,
            ErrorDetails {
                suggestions,
                input: input.map(str::to_owned),
                hint: Some(hint.into()),
                ..ErrorDetails::default()
            },
        )
    }

    /// A `Defect`, with what went wrong as the hint.
    pub fn defect(hint: impl Into<String>) -> Self {
        Self::new(
            ErrorTag::Defect,
            ErrorDetails {
                hint: Some(hint.into()),
                ..ErrorDetails::default()
            },
        )
    }

    pub fn exit_code(&self) -> u8 {
        self.error.tag.exit_code()
    }

    pub fn envelope(&self) -> CliErrorEnvelope {
        CliErrorEnvelope::new(
            (*self.error).clone(),
            Some(next_for(self.error.tag).to_owned()),
        )
    }

    /// The stderr text for the text audiences, ending with the `Next:` line.
    pub fn text(&self, style: Style) -> String {
        let mut out = style.error(&self.error.message);
        out.push('\n');
        if let Some(d) = &self.error.details {
            for (label, value) in detail_lines(d) {
                out.push_str(&format!("  {label}: {value}\n"));
            }
        }
        out.push_str(&format!("  Next: {}\n", next_for(self.error.tag)));
        out
    }
}

impl From<QueryError> for Failure {
    fn from(error: QueryError) -> Self {
        Self {
            error: Box::new(error),
            preface: None,
        }
    }
}

impl From<ClientError> for Failure {
    fn from(e: ClientError) -> Self {
        let mut details = ErrorDetails {
            hint: Some(e.to_string()),
            ..ErrorDetails::default()
        };
        match &e {
            ClientError::AppOutdated { app_version, api } => {
                details.app_version = Some(app_version.clone());
                details.api = Some(*api);
            }
            // What the app recorded, without the CLI's own wording around it.
            ClientError::BindFailed { error, .. } => details.hint = Some(error.clone()),
            _ => {}
        }
        Self::new(e.tag(), details)
    }
}

/// The detail lines text modes print, in a fixed order.
fn detail_lines(d: &ErrorDetails) -> Vec<(&'static str, String)> {
    let mut lines = Vec::new();
    let mut push = |label, value: &Option<String>| {
        if let Some(v) = value {
            lines.push((label, v.clone()));
        }
    };
    push("Input", &d.input);
    push("Host", &d.host);
    push("Metric", &d.metric);
    push("Series", &d.series);
    push("Last seen", &d.last_seen);
    push("App version", &d.app_version);
    push("Detail", &d.hint);
    if let Some(days) = d.max_range_days {
        lines.push(("Longest range", format!("{days} days")));
    }
    if !d.suggestions.is_empty() {
        lines.push(("Did you mean", format!("{}?", d.suggestions.join(", "))));
    }
    lines
}

/// What to do next for each tag: the envelope's `next` and the text modes' `Next:` line.
/// Every arm names a real command or tells the agent what to ask the user.
pub const fn next_for(tag: ErrorTag) -> &'static str {
    match tag {
        ErrorTag::Usage => "run statglass --help, or statglass <command> --help",
        ErrorTag::UnknownHost => "run statglass hosts to see host names",
        ErrorTag::UnknownMetric => {
            "run statglass metrics for metric ids, or statglass metrics --host <host> for the \
             stored series. Copy the exact series and single-quote it, as in \
             'cgroup.cpu{kind=docker,name=postgres}'"
        }
        ErrorTag::BadRange => {
            "use --since 2h, or --from/--to as 2026-11-03 15:00, 15:00 for today, or 3h ago"
        }
        ErrorTag::Busy => "retry in a few seconds",
        ErrorTag::HostOffline => {
            "use statglass events or statglass history for this host; per-app usage needs it \
             connected"
        }
        ErrorTag::HostDisabled => "ask the user to enable the host in StatGlass Settings",
        ErrorTag::PeerTooOld => {
            "ask the user to update StatGlass on that host; until then use statglass events or \
             statglass history for it"
        }
        ErrorTag::HistoryUnavailable => {
            "ask the user to quit and reopen StatGlass; until then statglass now still answers"
        }
        ErrorTag::AppNotRunning => "ask the user to open StatGlass (open -a StatGlass), then rerun",
        ErrorTag::AccessDisabled => {
            "ask the user to turn on Allow command-line access in StatGlass Settings"
        }
        ErrorTag::AccessUnavailable => {
            "ask the user to check StatGlass's logs or restart it; statglass doctor shows the error"
        }
        ErrorTag::AppNotInstalled => {
            "ask the user to install StatGlass and open it once (open -a StatGlass), then rerun"
        }
        ErrorTag::AppOutdated | ErrorTag::Unsupported => {
            "ask the user to quit and reopen StatGlass"
        }
        ErrorTag::Interrupted => "rerun the command",
        ErrorTag::Defect | ErrorTag::Unknown => {
            "rerun with the same arguments; if it repeats, report it with statglass doctor --json"
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audience::Audience;

    /// Every tag. `next_for`'s exhaustive match forces a string for a new tag; this list
    /// makes the test check it is a real instruction.
    const ALL_TAGS: [ErrorTag; 18] = [
        ErrorTag::Usage,
        ErrorTag::UnknownHost,
        ErrorTag::UnknownMetric,
        ErrorTag::BadRange,
        ErrorTag::Busy,
        ErrorTag::HostOffline,
        ErrorTag::HostDisabled,
        ErrorTag::PeerTooOld,
        ErrorTag::HistoryUnavailable,
        ErrorTag::AccessDisabled,
        ErrorTag::AccessUnavailable,
        ErrorTag::AppNotRunning,
        ErrorTag::AppNotInstalled,
        ErrorTag::AppOutdated,
        ErrorTag::Unsupported,
        ErrorTag::Interrupted,
        ErrorTag::Defect,
        ErrorTag::Unknown,
    ];

    #[test]
    fn every_tag_has_an_actionable_next() {
        for tag in ALL_TAGS {
            let next = next_for(tag);
            assert!(
                next.contains("statglass")
                    || next.contains(" --")
                    || next.starts_with("ask the user")
                    || next.contains("retry")
                    || next.contains("rerun"),
                "{tag:?}: {next}"
            );
        }
    }

    /// `statglass guide errors` lists each tag on the line of its exit code.
    #[test]
    fn the_errors_guide_lists_every_tag_under_its_exit_code() {
        let errors = crate::guide::TOPICS
            .iter()
            .find(|(name, _)| *name == "errors")
            .unwrap()
            .1;
        for tag in ALL_TAGS {
            let prefix = format!("{} ", tag.exit_code());
            let line = errors
                .lines()
                .find(|l| l.trim_start().starts_with(&prefix))
                .unwrap_or_else(|| panic!("no line for exit {}", tag.exit_code()));
            assert!(line.contains(&format!("{tag:?}")), "{tag:?} not in: {line}");
        }
    }

    /// Every way to get exit 6 is named in plain words wherever exit 6 is summarized.
    #[test]
    fn every_exit_6_cause_is_named_in_help_guide_and_skill() {
        let causes = [
            (ErrorTag::AppNotRunning, "StatGlass not running"),
            (ErrorTag::AppNotInstalled, "not installed"),
            (ErrorTag::AccessDisabled, "command-line access off"),
            (ErrorTag::AccessUnavailable, "could not open its socket"),
            (ErrorTag::AppOutdated, "older than this tool"),
            (ErrorTag::Unsupported, "does not support the request"),
        ];
        for tag in ALL_TAGS {
            let listed = causes.iter().any(|(t, _)| *t == tag);
            assert_eq!(listed, tag.exit_code() == 6, "{tag:?}");
        }
        let texts = [
            ("--help", crate::cli::ROOT_LONG),
            ("guide", crate::guide::GUIDE),
            ("guide errors", crate::guide::TOPICS[2].1),
            ("SKILL.md", include_str!("../skill/SKILL.md")),
        ];
        for (name, text) in texts {
            let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
            for (tag, cause) in causes {
                assert!(
                    text.contains(cause),
                    "{name} does not name {tag:?} ({cause})"
                );
            }
        }
    }

    #[test]
    fn text_ends_with_next_and_lists_suggestions() {
        let style = Style {
            audience: Audience::Agent,
            stdout_color: false,
            stderr_color: false,
        };
        let f = Failure::usage(Some("hostz"), "no such command", vec!["hosts".into()]);
        let text = f.text(style);
        assert!(text.starts_with("Invalid arguments.\n"), "{text}");
        assert!(text.contains("  Did you mean: hosts?\n"), "{text}");
        let last = text.lines().last().unwrap();
        assert_eq!(
            last,
            "  Next: run statglass --help, or statglass <command> --help"
        );
        let env = f.envelope();
        assert_eq!(env.error.details.unwrap().suggestions, vec!["hosts"]);
        assert!(!env.error.retryable);
    }
}

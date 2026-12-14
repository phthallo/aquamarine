//! ActiveSupport's zone names, which the `timezone` preference may hold
//! besides IANA names: `ActiveSupport::TimeZone::MAPPING` from Rails 8.
#[rustfmt::skip]
const MAPPING: &[(&str, &str)] = &[
    ("International Date Line West", "Etc/GMT+12"), ("Midway Island", "Pacific/Midway"), ("American Samoa", "Pacific/Pago_Pago"),
    ("Hawaii", "Pacific/Honolulu"), ("Alaska", "America/Juneau"), ("Pacific Time (US & Canada)", "America/Los_Angeles"),
    ("Tijuana", "America/Tijuana"), ("Mountain Time (US & Canada)", "America/Denver"), ("Arizona", "America/Phoenix"),
    ("Chihuahua", "America/Chihuahua"), ("Mazatlan", "America/Mazatlan"), ("Central Time (US & Canada)", "America/Chicago"),
    ("Saskatchewan", "America/Regina"), ("Guadalajara", "America/Mexico_City"), ("Mexico City", "America/Mexico_City"),
    ("Monterrey", "America/Monterrey"), ("Central America", "America/Guatemala"), ("Eastern Time (US & Canada)", "America/New_York"),
    ("Indiana (East)", "America/Indiana/Indianapolis"), ("Bogota", "America/Bogota"), ("Lima", "America/Lima"),
    ("Quito", "America/Lima"), ("Atlantic Time (Canada)", "America/Halifax"), ("Caracas", "America/Caracas"),
    ("La Paz", "America/La_Paz"), ("Santiago", "America/Santiago"), ("Asuncion", "America/Asuncion"),
    ("Newfoundland", "America/St_Johns"), ("Brasilia", "America/Sao_Paulo"), ("Buenos Aires", "America/Argentina/Buenos_Aires"),
    ("Montevideo", "America/Montevideo"), ("Georgetown", "America/Guyana"), ("Puerto Rico", "America/Puerto_Rico"),
    ("Greenland", "America/Nuuk"), ("Mid-Atlantic", "Atlantic/South_Georgia"), ("Azores", "Atlantic/Azores"),
    ("Cape Verde Is.", "Atlantic/Cape_Verde"), ("Dublin", "Europe/Dublin"), ("Edinburgh", "Europe/London"),
    ("Lisbon", "Europe/Lisbon"), ("London", "Europe/London"), ("Casablanca", "Africa/Casablanca"),
    ("Monrovia", "Africa/Monrovia"), ("UTC", "Etc/UTC"), ("Belgrade", "Europe/Belgrade"),
    ("Bratislava", "Europe/Bratislava"), ("Budapest", "Europe/Budapest"), ("Ljubljana", "Europe/Ljubljana"),
    ("Prague", "Europe/Prague"), ("Sarajevo", "Europe/Sarajevo"), ("Skopje", "Europe/Skopje"),
    ("Warsaw", "Europe/Warsaw"), ("Zagreb", "Europe/Zagreb"), ("Brussels", "Europe/Brussels"),
    ("Copenhagen", "Europe/Copenhagen"), ("Madrid", "Europe/Madrid"), ("Paris", "Europe/Paris"),
    ("Amsterdam", "Europe/Amsterdam"), ("Berlin", "Europe/Berlin"), ("Bern", "Europe/Zurich"),
    ("Zurich", "Europe/Zurich"), ("Rome", "Europe/Rome"), ("Stockholm", "Europe/Stockholm"),
    ("Vienna", "Europe/Vienna"), ("West Central Africa", "Africa/Algiers"), ("Bucharest", "Europe/Bucharest"),
    ("Cairo", "Africa/Cairo"), ("Helsinki", "Europe/Helsinki"), ("Kyiv", "Europe/Kyiv"),
    ("Riga", "Europe/Riga"), ("Sofia", "Europe/Sofia"), ("Tallinn", "Europe/Tallinn"),
    ("Vilnius", "Europe/Vilnius"), ("Athens", "Europe/Athens"), ("Istanbul", "Europe/Istanbul"),
    ("Minsk", "Europe/Minsk"), ("Jerusalem", "Asia/Jerusalem"), ("Harare", "Africa/Harare"),
    ("Pretoria", "Africa/Johannesburg"), ("Kaliningrad", "Europe/Kaliningrad"), ("Moscow", "Europe/Moscow"),
    ("St. Petersburg", "Europe/Moscow"), ("Volgograd", "Europe/Volgograd"), ("Samara", "Europe/Samara"),
    ("Kuwait", "Asia/Kuwait"), ("Riyadh", "Asia/Riyadh"), ("Nairobi", "Africa/Nairobi"),
    ("Baghdad", "Asia/Baghdad"), ("Tehran", "Asia/Tehran"), ("Abu Dhabi", "Asia/Muscat"),
    ("Muscat", "Asia/Muscat"), ("Baku", "Asia/Baku"), ("Tbilisi", "Asia/Tbilisi"),
    ("Yerevan", "Asia/Yerevan"), ("Kabul", "Asia/Kabul"), ("Ekaterinburg", "Asia/Yekaterinburg"),
    ("Islamabad", "Asia/Karachi"), ("Karachi", "Asia/Karachi"), ("Tashkent", "Asia/Tashkent"),
    ("Chennai", "Asia/Kolkata"), ("Kolkata", "Asia/Kolkata"), ("Mumbai", "Asia/Kolkata"),
    ("New Delhi", "Asia/Kolkata"), ("Kathmandu", "Asia/Kathmandu"), ("Dhaka", "Asia/Dhaka"),
    ("Sri Jayawardenepura", "Asia/Colombo"), ("Almaty", "Asia/Almaty"), ("Astana", "Asia/Almaty"),
    ("Novosibirsk", "Asia/Novosibirsk"), ("Rangoon", "Asia/Yangon"), ("Bangkok", "Asia/Bangkok"),
    ("Hanoi", "Asia/Bangkok"), ("Jakarta", "Asia/Jakarta"), ("Krasnoyarsk", "Asia/Krasnoyarsk"),
    ("Beijing", "Asia/Shanghai"), ("Chongqing", "Asia/Chongqing"), ("Hong Kong", "Asia/Hong_Kong"),
    ("Urumqi", "Asia/Urumqi"), ("Kuala Lumpur", "Asia/Kuala_Lumpur"), ("Singapore", "Asia/Singapore"),
    ("Taipei", "Asia/Taipei"), ("Perth", "Australia/Perth"), ("Irkutsk", "Asia/Irkutsk"),
    ("Ulaanbaatar", "Asia/Ulaanbaatar"), ("Seoul", "Asia/Seoul"), ("Osaka", "Asia/Tokyo"),
    ("Sapporo", "Asia/Tokyo"), ("Tokyo", "Asia/Tokyo"), ("Yakutsk", "Asia/Yakutsk"),
    ("Darwin", "Australia/Darwin"), ("Adelaide", "Australia/Adelaide"), ("Canberra", "Australia/Canberra"),
    ("Melbourne", "Australia/Melbourne"), ("Sydney", "Australia/Sydney"), ("Brisbane", "Australia/Brisbane"),
    ("Hobart", "Australia/Hobart"), ("Vladivostok", "Asia/Vladivostok"), ("Guam", "Pacific/Guam"),
    ("Port Moresby", "Pacific/Port_Moresby"), ("Magadan", "Asia/Magadan"), ("Srednekolymsk", "Asia/Srednekolymsk"),
    ("Solomon Is.", "Pacific/Guadalcanal"), ("New Caledonia", "Pacific/Noumea"), ("Fiji", "Pacific/Fiji"),
    ("Kamchatka", "Asia/Kamchatka"), ("Marshall Is.", "Pacific/Majuro"), ("Auckland", "Pacific/Auckland"),
    ("Wellington", "Pacific/Auckland"), ("Nuku'alofa", "Pacific/Tongatapu"), ("Tokelau Is.", "Pacific/Fakaofo"),
    ("Chatham Is.", "Pacific/Chatham"), ("Samoa", "Pacific/Apia"),
];

/// Whether the `timezone` validations of `User` and `Account` accept it:
/// an ActiveSupport name or one of the IANA zones they map to.
pub fn valid(name: &str) -> bool {
    MAPPING
        .iter()
        .any(|(rails, iana)| *rails == name || *iana == name)
}

/// Whether `ActiveSupport::TimeZone[name]` finds a zone: an ActiveSupport
/// name or any tz database identifier.
pub fn known(name: &str) -> bool {
    MAPPING.iter().any(|(rails, _)| *rails == name) || name.parse::<chrono_tz::Tz>().is_ok()
}

/// One `(label, IANA name)` per IANA zone that [`valid`] accepts, UTC
/// first, then by name. Labels follow the app's timezone picker
/// (`timezone_picker.tsx`): "Australia/Sydney · GMT+11", the offset as it
/// is right now.
pub fn options() -> Vec<(String, &'static str)> {
    use chrono::{Offset, TimeZone};

    let now = chrono::Utc::now().naive_utc();
    let mut identifiers: Vec<&'static str> = MAPPING.iter().map(|(_, iana)| *iana).collect();
    identifiers.sort_unstable();
    identifiers.dedup();
    let mut options: Vec<(String, &'static str)> = identifiers
        .into_iter()
        .map(|iana| {
            // "UTC-12" already says its offset.
            if let Some(name) = etc_label(iana) {
                return (name, iana);
            }
            let name = iana.replace('_', " ");
            let label = match iana.parse::<chrono_tz::Tz>() {
                Ok(tz) => {
                    let offset = tz.offset_from_utc_datetime(&now).fix().local_minus_utc();
                    let sign = if offset < 0 { '-' } else { '+' };
                    let (hours, minutes) = (offset.abs() / 3600, offset.abs() % 3600 / 60);
                    match (offset, minutes) {
                        (0, _) => format!("{name} · GMT"),
                        (_, 0) => format!("{name} · GMT{sign}{hours}"),
                        _ => format!("{name} · GMT{sign}{hours}:{minutes:02}"),
                    }
                }
                Err(_) => name,
            };
            (label, iana)
        })
        .collect();
    options.sort_by_key(|(_, iana)| *iana != "Etc/UTC");
    options
}

/// `etcZoneLabel` in `clients/app/src/zone.ts`: "UTC-12" for
/// "Etc/GMT+12", whose sign is the reverse of its offset, and "UTC" for
/// "Etc/UTC".
fn etc_label(iana: &str) -> Option<String> {
    let rest = iana.strip_prefix("Etc/")?;
    if rest == "UTC" {
        return Some("UTC".into());
    }
    let offset = rest.strip_prefix("GMT")?;
    let (sign, hours) = if let Some(hours) = offset.strip_prefix('+') {
        ('-', hours)
    } else if let Some(hours) = offset.strip_prefix('-') {
        ('+', hours)
    } else {
        return offset.is_empty().then(|| "UTC".into());
    };
    Some(if hours == "0" {
        "UTC".into()
    } else {
        format!("UTC{sign}{hours}")
    })
}

/// The IANA zone for an ActiveSupport name, or the name itself.
pub fn iana(name: &str) -> &str {
    MAPPING
        .iter()
        .find(|(rails, _)| *rails == name)
        .map_or(name, |(_, iana)| iana)
}

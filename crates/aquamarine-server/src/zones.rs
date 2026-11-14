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

/// `timezone_options`: one `(label, IANA name)` per IANA zone in
/// `ActiveSupport::TimeZone.all` order (standard offset, then name),
/// labelled with the zone named after the city, else the first one.
pub fn options() -> Vec<(String, &'static str)> {
    use chrono::TimeZone;
    use chrono_tz::OffsetComponents;

    let now = chrono::Utc::now().naive_utc();
    let mut zones: Vec<(i64, &'static str, &'static str)> = MAPPING
        .iter()
        .map(|(name, iana)| {
            let offset = iana.parse::<chrono_tz::Tz>().map_or(0, |tz| {
                tz.offset_from_utc_datetime(&now)
                    .base_utc_offset()
                    .num_seconds()
            });
            (offset, *name, *iana)
        })
        .collect();
    zones.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(b.1)));
    let mut identifiers: Vec<&'static str> = Vec::new();
    for (_, _, iana) in &zones {
        if !identifiers.contains(iana) {
            identifiers.push(iana);
        }
    }
    identifiers
        .into_iter()
        .map(|iana| {
            let city = iana.rsplit('/').next().unwrap_or(iana).replace('_', " ");
            let group = || zones.iter().filter(|z| z.2 == iana);
            let (offset, name, _) = group()
                .find(|z| z.1 == city)
                .or_else(|| group().next())
                .expect("each identifier came from a zone");
            let sign = if *offset < 0 { '-' } else { '+' };
            let minutes = offset.abs() / 60;
            let label = format!("(GMT{sign}{:02}:{:02}) {name}", minutes / 60, minutes % 60);
            (label, iana)
        })
        .collect()
}

/// The IANA zone for an ActiveSupport name, or the name itself.
pub fn iana(name: &str) -> &str {
    MAPPING
        .iter()
        .find(|(rails, _)| *rails == name)
        .map_or(name, |(_, iana)| iana)
}

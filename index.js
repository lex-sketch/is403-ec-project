require('dotenv').config();
let express = require('express');
let path = require('path');
let bodyParser = require('body-parser');
let session = require('express-session');

let lookupQueue = Promise.resolve();
let lastLookupTime = 0;


let app = express();

//parser
app.use(bodyParser.urlencoded( {extended: true} ));
app.use(bodyParser.json());

//ejs
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// map cache
const coordinateCache = new Map();

//listener
const port = process.env.PORT || 3000;

//database connection
const knex = require('knex')({
    client: 'pg',
    connection: process.env.DATABASE_URL
});

module.exports = knex;

if (!process.env.SESSION_SECRET) {
    throw new Error('SESSION_SECRET must be set in the environment');
}

app.use(session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false
}));

app.use(express.static(path.join(__dirname, "public")))

//functions
// Send anyone who hasn't logged in back to the home page
function requireLogin(req, res, next) {
    if (req.session.loggedIn) {
        next();
    } else {
        res.redirect("/");
    }
}

//paths
//root path
app.get('/', (req, res) => {
    console.log(req.url);
    res.render('index', {   loggedIn: req.session.loggedIn  });
})


app.post("/login", (req, res) => {
    knex.select().from("users")
        .where("user_email", req.body.username)
        .andWhere("password", req.body.password)
        .then(users => {
            if (users.length === 0) {
                req.session.loggedIn = false;
                res.send("<script>alert('cannot log in'); window.location.href = '/';</script>");
            } else {
                req.session.loggedIn = true;
                res.redirect("/");
            }
    })
    .catch(err => {
        console.log(err);
        res.status(500).send("Database error: " + err.message);
    });
})

//get maps api route
app.get("/api/country", requireLogin, async (req, res) => {
    const name = req.query.country;

    if (typeof name !== "string" || !name.trim()) {
        return res.status(400).json({ error: "Invalid country" });
    }

    try {
        const country = await knex("country")
            .select("country_name")
            .where("country_name", name)
            .first();

        if (!country) {
            return res.status(404).json({ error: "Country not in catalog" });
        }

        const countryName = country.country_name;
        let coordinates = coordinateCache.get(countryName);

        if (!coordinates) {
            // Serialize uncached requests and start them at least one second apart.
            const lookup = lookupQueue.then(async () => {
                const wait = Math.max(0, 1000 - (Date.now() - lastLookupTime));
                if (wait) {
                    await new Promise(resolve => setTimeout(resolve, wait));
                }

                lastLookupTime = Date.now();

                const url = new URL("https://nominatim.openstreetmap.org/search");
                url.searchParams.set("country", countryName);
                url.searchParams.set("format", "jsonv2");
                url.searchParams.set("limit", "1");

                const response = await fetch(url, {
                    headers: {
                        "User-Agent": "LexCountryCatalog/1.0",
                        "Accept-Language": "en"
                    }
                });

                if (!response.ok) throw new Error("Map lookup failed");

                const places = await response.json();
                if (!places.length) return null;

                return {
                    lat: Number(places[0].lat),
                    lon: Number(places[0].lon)
                };
            });

            lookupQueue = lookup.catch(() => {});
            coordinates = await lookup;

            if (!coordinates) {
                return res.status(404).json({ error: "Location not found" });
            }

            coordinateCache.set(countryName, coordinates);
        }

        res.json({
            name: countryName,
            ...coordinates,
            zoom: 5
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Error retrieving map" });
    }
});

// logs out of the page as well as destroys the cookie
app.get("/logout", (req, res) => {
    req.session.destroy(() => {
       res.redirect("/"); 
    });
});

//pulls data from country database table
app.get("/records", requireLogin, (req, res) => { //renders page as well as database on the page
    knex.select("country_id","country_name", "popular_site", "capital", "population", "visited").from("country")
        .then(countries => {
            res.render("records", {countries: countries});
        })
        .catch(err => {
            console.log(err);
            res.status(500).send("Database error: " + err.message);
        });
    //res.render("records", { countries: countries });
})

//user database loadin
app.get("/users", requireLogin, (req, res) => {
    knex.select("user_email", "user_firstname", "user_lastname", "user_image").from("users")
        .then(users => {
            res.render("users", { users: users });
        })
        .catch(err => {
            console.log(err);
            res.status(500).send("Database error: " + err.message);
        });
});

//add country
app.get("/addCountry", requireLogin, (req, res) => {
    res.render("add");
});

//edit user logic POST and GET
app.get("/editCountry/:country_id", requireLogin, (req, res) => {
    knex.select().from("country")
        .where("country_id", req.params.country_id) //getting the parameter from the URL
        .then(country => {
            if (country.length === 0) {
                res.status(404).send("User not found");
            } else {
                res.render("edit", { country: country[0] });
            }
        })
        .catch(err => {
            console.log(err);
            res.status(500).send("Database error: " + err.message);
        })
})

app.post("/editCountry/:country_id", requireLogin, (req, res) => {
    knex.update(
        {
            country_name: req.body.country_name,
            popular_site: req.body.popular_site,
            capital: req.body.capital,
            population: req.body.population,
            visited: req.body.visited || null
            //user_image: req.file ? req.file.filename : null
        }
    ).from("country")
    .where("country_id", req.params.country_id) //need to find the record equal to that paramater
    .then(() => {
        res.redirect("/records");
    })
    .catch(err => {
        console.log(err);
        res.status(500).send("Database error: " + err.message);
    });
});

//delete country
app.post("/deleteCountry/:country_id", requireLogin, (req, res) => {
    knex.delete().from("country")
        .where("country_id", req.params.country_id)
        .then(() => {
            res.redirect("/records"); //returns to country records page
        })
        .catch(err => {
            console.log(err);
            res.status(500).send("Database error: " + err.message);
        })
})

//submit to database
app.post('/addCountry', requireLogin, (req, res) => {
    knex.insert(
        {
            country_name: req.body.country_name,
            popular_site: req.body.popular_site,
            capital: req.body.capital,
            population: req.body.population,
            visited: req.body.visited || null
            //user_image: req.file ? req.file.filename : null //embedded if statement to check if a file was uploaded, if so, use the filename, otherwise set it to null
        }
    ).into("country")
        .then(() => {
            res.redirect("/records");
        })
        .catch(err => {
            console.log(err);
            res.status(500).send("Database error: " + err.message);
        });
});


app.listen(port, () => 
    {
        console.log(`Server is listening on port ${port}`);
    }
);

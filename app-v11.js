
const $ = id => document.getElementById(id);
let db, user, customers = [], records = [], pages = [];

const msg = t => $('msg').textContent = t;
const check = r => {
  if (r.error) throw r.error;
  return r.data;
};

const run = fn => async e => {
  e?.preventDefault();
  const b = e?.submitter || e?.currentTarget;
  if (b?.tagName === 'BUTTON') b.disabled = true;
  try {
    await fn(e);
  } catch (err) {
    msg(err.message || String(err));
  } finally {
    if (b?.tagName === 'BUTTON') b.disabled = false;
  }
};

async function connect() {
  const url = $('url').value.trim();
  const key = $('key').value.trim();

  if (!key) throw Error('Paste your public API key');
  if (key.startsWith('sb_secret_')) {
    throw Error('Use a public key only');
  }
  if (!key.startsWith('sb_publishable_')) {
    try {
      const p = JSON.parse(atob(key.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
      if (p.role !== 'anon') throw Error();
    } catch {
      throw Error('Use a publishable or anon key');
    }
  }

  msg('Testing connection...');
  const response = await fetch(url + '/auth/v1/settings', {
    headers: { apikey: key }
  });

  if (!response.ok) {
    throw Error('Connection failed: ' + response.status);
  }

  db = supabase.createClient(url, key);
  localStorage.setItem('wbconfig11', JSON.stringify([url, key]));

  $('setup').hidden = true;
  $('reset').hidden = false;

  const data = check(await db.auth.getSession());
  user = data.session?.user || null;
  await show();
  msg('Connection successful');
}

async function show() {
  $('auth').hidden = !!user;
  $('app').hidden = !user;
  if (user) await refresh();
}

$('connect').onclick = run(connect);

$('reset').onclick = () => {
  localStorage.removeItem('wbconfig11');
  localStorage.removeItem('wbconfig');
  location.reload();
};

$('login').onclick = run(async () => {
  const data = check(await db.auth.signInWithPassword({
    email: $('email').value.trim(),
    password: $('password').value
  }));
  user = data.user;
  await show();
  msg('Signed in successfully');
});

$('signup').onclick = run(async () => {
  if ($('password').value.length < 8) {
    throw Error('Use at least 8 characters');
  }
  const data = check(await db.auth.signUp({
    email: $('email').value.trim(),
    password: $('password').value
  }));
  user = data.session?.user || null;
  await show();
  msg(user ? 'Registered' : 'Confirm your email');
});

$('logout').onclick = run(async () => {
  check(await db.auth.signOut());
  user = null;
  customers = [];
  records = [];
  pages = [];
  preview();
  await show();
  msg('Signed out');
});

function el(tag, text) {
  const x = document.createElement(tag);
  x.textContent = text;
  return x;
}

function button(text, fn) {
  const b = el('button', text);
  b.onclick = run(fn);
  return b;
}

async function refresh() {
  customers = check(await db.from('customers')
    .select('*').eq('owner', user.id).order('name'));

  records = check(await db.from('waybills')
    .select('*').eq('owner', user.id)
    .order('created_at', {ascending:false}));

  $('customer').replaceChildren(
    new Option('Select customer', ''),
    ...customers.map(c => new Option(c.name, c.id))
  );
  render();
}

$('customerForm').onsubmit = run(async () => {
  check(await db.from('customers').insert({
    owner: user.id,
    name: $('name').value.trim(),
    email: $('recipient').value.trim()
  }));
  $('customerForm').reset();
  await refresh();
  msg('Customer saved');
});

function preview() {
  $('preview').replaceChildren(
    el('small', pages.length + ' pages'),
    ...pages.map(p => {
      const i = new Image();
      i.src = p;
      return i;
    })
  );
}

async function addFiles(e) {
  for (const f of e.target.files) {
    if (pages.length >= 10) {
      throw Error('Maximum 10 pages');
    }
    const bitmap = await createImageBitmap(f);
    const scale = Math.min(1, 1600 /
      Math.max(bitmap.width, bitmap.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bitmap.width * scale);
    c.height = Math.round(bitmap.height * scale);
    c.getContext('2d').drawImage(bitmap, 0, 0,
      c.width, c.height);
    bitmap.close();
    pages.push(c.toDataURL('image/jpeg', 0.8));
    preview();
  }
  e.target.value = '';
}

$('camera').onchange = run(addFiles);
$('gallery').onchange = run(addFiles);
$('clear').onclick = () => {
  pages = [];
  preview();
};

const today = new Date();
$('date').value = new Date(
  today.getTime() - today.getTimezoneOffset()*60000
).toISOString().slice(0,10);

$('waybillForm').onsubmit = run(async () => {
  if (!pages.length) throw Error('Capture a photo');

  const c = customers.find(
    c => c.id === $('customer').value
  );

  if (!c) throw Error('Select customer');

  const number = $('number').value.trim();
  if (!number) throw Error('Enter waybill number');

  if (records.some(r => r.number === number)) {
    throw Error('Duplicate waybill');
  }

  const pdf = new jspdf.jsPDF();

  for (let i = 0; i < pages.length; i++) {
    if (i) pdf.addPage();
    const p = pdf.getImageProperties(pages[i]);
    const s = Math.min(190/p.width, 277/p.height);
    pdf.addImage(pages[i], 'JPEG',
      (210-p.width*s)/2, 10, p.width*s, p.height*s);
  }

  const path = user.id + '/' +
    crypto.randomUUID() + '.pdf';

  check(await db.storage.from('waybills').upload(
    path, pdf.output('blob'),
    {contentType:'application/pdf'}
  ));

  try {
    check(await db.from('waybills').insert({
      owner: user.id,
      number,
      customer_name: c.name,
      customer_email: c.email,
      vehicle: $('vehicle').value,
      driver: $('driver').value,
      date: $('date').value,
      path
    }));
  } catch (err) {
    await db.storage.from('waybills').remove([path]);
    throw err;
  }

  pages = [];
  preview();
  $('number').value = '';
  await refresh();
  msg('Waybill saved successfully');
});

async function getFile(r) {
  const blob = check(await db.storage
    .from('waybills').download(r.path));
  return new File([blob],
    r.number.replace(/[^a-zA-Z0-9_-]/g,'_') + '.pdf',
    {type:'application/pdf'});
}

function render() {
  $('stats').replaceChildren(
    el('div', 'Waybills: ' + records.length),
    el('div', 'Customers: ' + customers.length),
    el('div', 'Sent: ' +
      records.filter(r => r.sent).length),
    el('div', 'Pending: ' +
      records.filter(r => !r.sent).length)
  );

  const q = $('search').value.toLowerCase();
  $('records').replaceChildren();

  for (const r of records.filter(r =>
    [r.number,r.customer_name,r.vehicle]
      .join(' ').toLowerCase().includes(q))) {

    const a = el('article', '');
    a.append(
      el('strong', r.number + ' - ' + r.customer_name),
      el('small', r.date + ' | ' +
        (r.sent ? 'Marked sent' : 'Pending'))
    );

    a.append(button('Download PDF', async () => {
      const f = await getFile(r);
      const url = URL.createObjectURL(f);
      const link = document.createElement('a');
      link.href = url;
      link.download = f.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url),30000);
    }));

    a.append(button('Share PDF', async () => {
      const f = await getFile(r);
      if (!navigator.canShare?.({files:[f]})) {
        throw Error('Download PDF and attach manually');
      }
      await navigator.share({
        files:[f],
        title:'Waybill ' + r.number
      });
      msg('Verify recipient: ' + r.customer_email);
    }));

    a.append(button('Open email draft', () => {
      location.href = 'mailto:' +
        encodeURIComponent(r.customer_email) +
        '?subject=' + encodeURIComponent('Waybill ' + r.number);
      msg('Attach the downloaded PDF manually');
    }));

    a.append(button(r.sent ? 'Mark pending' : 'Mark sent',
      async () => {
        check(await db.from('waybills')
          .update({sent:!r.sent})
          .eq('id',r.id).eq('owner',user.id));
        await refresh();
      }
    ));

    $('records').append(a);
  }
}

$('search').oninput = render;

try {
  const cfg = JSON.parse(
    localStorage.getItem('wbconfig11')
  );
  if (cfg) {
    $('key').value = cfg[1];
    run(connect)();
  }
} catch (err) {
  msg(err.message);
}

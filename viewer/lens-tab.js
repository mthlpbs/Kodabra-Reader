const stored = await chrome.storage.session.get('lensShot');
const shot = stored.lensShot;
await chrome.storage.session.remove('lensShot');
if (!shot?.data) {
  location.replace('https://lens.google.com/');
} else {
  const blob = await (await fetch(shot.data)).blob();
  const form = document.createElement('form');
  form.method = 'POST';
  form.enctype = 'multipart/form-data';
  form.action = `https://lens.google.com/v3/upload?ep=ccm&s=&st=${Date.now()}`;
  const file = document.createElement('input');
  file.type = 'file';
  file.name = 'encoded_image';
  const data = new DataTransfer();
  data.items.add(new File([blob], 'image.jpg', { type: 'image/jpeg' }));
  file.files = data.files;
  const dim = document.createElement('input');
  dim.type = 'hidden';
  dim.name = 'processed_image_dimensions';
  dim.value = `${shot.w},${shot.h}`;
  form.append(file, dim);
  document.body.append(form);
  form.submit();
}
